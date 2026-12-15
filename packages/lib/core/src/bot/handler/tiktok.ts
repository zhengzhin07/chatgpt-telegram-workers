import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { isGroupChat } from '../auth';
import { telegramOK } from './group-utilities';

const ORIGIN = 'https://www.tiktok.com';
const BACKUP_ORIGIN = 'https://www.tikwm.com';
const PAGE_LIMIT = 3 * 1024 * 1024;
const VIDEO_LIMIT_MB = 45;
const VIDEO_LIMIT = VIDEO_LIMIT_MB * 1024 * 1024;
const GROUP_REPLY_LIFETIME_MS = 60_000;
const SOURCE_BUDGET_MS = 22_000;
const BACKUP_RETRY_INTERVAL_MS = 1_250;
const MAX_PUBLIC_RENDITIONS = 3;
const VIDEO_PATH = /^\/@([\w.]{1,50})\/video\/(\d{15,25})\/?$/;
const PAGE_HOSTS = new Set(['www.tiktok.com', 'tiktok.com', 'm.tiktok.com']);
const SHORT_HOSTS = new Set(['vm.tiktok.com', 'vt.tiktok.com']);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const dateFormat = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' });

interface TikTokRendition {
    UrlList?: unknown;
    urlList?: unknown;
}

interface TikTokPost {
    id?: string;
    desc?: string;
    createTime?: string | number;
    privateItem?: boolean;
    secret?: boolean;
    forFriend?: boolean;
    isProhibited?: boolean;
    takeDown?: number | boolean;
    item_control?: { can_repost?: boolean; can_download?: boolean };
    downloadEnabled?: boolean;
    imagePost?: unknown;
    author?: { uniqueId?: string; nickname?: string };
    video?: {
        downloadAddr?: unknown;
        download?: unknown;
        downloadAddrStruct?: unknown;
        PlayAddrStruct?: TikTokRendition;
        bitrateInfo?: Array<{ PlayAddr?: TikTokRendition } | null>;
        duration?: number;
    };
    music?: { title?: string; authorName?: string };
}

class FileTooLarge extends Error {}
class SourceUnavailable extends Error {
    constructor(readonly status?: number) {
        super('TikTok source unavailable');
    }
}
class BackupLookupFailed extends Error {}

class BackupRateLimited extends Error {
    constructor(readonly retryAfter: string | null) {
        super('TikTok backup rate limited');
    }
}

function probeError(error: unknown) {
    return error instanceof SourceUnavailable ? (error.status ?? 'redirect') : (error as Error)?.constructor?.name;
}

function isHttps(url: URL): boolean {
    return url.protocol === 'https:' && !url.username && !url.password && !url.port;
}

function videoPage(url: URL): URL | null {
    if (!isHttps(url)) {
        return null;
    }
    if (PAGE_HOSTS.has(url.hostname) && VIDEO_PATH.test(url.pathname)) {
        return new URL(url.pathname.replace(/\/$/, ''), ORIGIN);
    }
    if (
        (SHORT_HOSTS.has(url.hostname) && /^\/[\w-]+\/?$/.test(url.pathname)) ||
        (PAGE_HOSTS.has(url.hostname) && /^\/t\/[\w-]+\/?$/.test(url.pathname))
    ) {
        return new URL(`${url.origin}${url.pathname}`);
    }
    return null;
}

function isVideoCdn(url: URL): boolean {
    return (
        isHttps(url) &&
        (/^v\d[\w-]*\.tiktok\.com$/.test(url.hostname) ||
            /\.(?:tiktokcdn(?:-us|-eu)?\.com|tiktokv\.(?:com|us))$/.test(url.hostname))
    );
}

function backupMedia(url: URL): boolean {
    return (
        isVideoCdn(url) ||
        (isHttps(url) && url.origin === BACKUP_ORIGIN && url.pathname.startsWith('/video/media/wmplay/'))
    );
}

async function resolveResponse(
    entry: URL,
    allowed: (url: URL) => URL | null,
    headers: Record<string, string>,
    signal: AbortSignal,
    trace?: (stage: string, outcome: unknown) => void,
): Promise<{ url: URL; response: Response }> {
    let url = allowed(entry);
    for (let step = 0; url && step < 5; step++) {
        const response = await fetch(url.href, { redirect: 'manual', headers, signal });
        if (response.ok) {
            return { url, response };
        }
        const location = response.headers.get('Location');
        await response.body?.cancel();
        if (!REDIRECTS.has(response.status) || !location) {
            throw new SourceUnavailable(response.status);
        }
        const next = new URL(location, url);
        const verified = allowed(next);
        trace?.('redirect', {
            status: response.status,
            from: url.hostname,
            to: next.hostname,
            path: next.pathname
                .split('/')
                .slice(1, 5)
                .join('/')
                .replace(/[\w-]{30,}/g, '[id]'),
            port: next.port,
            scheme: next.protocol,
            allowed: !!verified,
        });
        url = verified;
    }
    throw new SourceUnavailable();
}

async function readLimited(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>[]> {
    if (!response.body || Number(response.headers.get('Content-Length')) > limit) {
        await response.body?.cancel();
        throw new FileTooLarge();
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                return chunks;
            }
            bytes += value.byteLength;
            if (bytes > limit) {
                await reader.cancel();
                throw new FileTooLarge();
            }
            chunks.push(
                value.buffer instanceof ArrayBuffer
                    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
                    : new Uint8Array(value),
            );
        }
    } finally {
        reader.releaseLock();
    }
}

function readPost(html: string, id: string): TikTokPost | undefined {
    const block =
        /<script\b[^>]*\bid=["'](__UNIVERSAL_DATA_FOR_REHYDRATION__|SIGI_STATE)["'][^>]*>([\s\S]*?)<\/script>/gi;
    for (const script of html.matchAll(block)) {
        try {
            const data = JSON.parse(script[2]) as {
                __DEFAULT_SCOPE__?: {
                    'webapp.video-detail'?: { statusCode?: number; itemInfo?: { itemStruct?: TikTokPost } };
                };
                ItemModule?: Record<string, TikTokPost>;
            };
            const detail = data.__DEFAULT_SCOPE__?.['webapp.video-detail'];
            const post = detail ? (detail.statusCode ? undefined : detail.itemInfo?.itemStruct) : data.ItemModule?.[id];
            if (
                post?.id === id &&
                !post.privateItem &&
                !post.secret &&
                !post.forFriend &&
                !post.isProhibited &&
                !post.takeDown &&
                !post.imagePost
            ) {
                return post;
            }
        } catch {
            // Other public page state can still contain this post.
        }
    }
    return undefined;
}

function trim(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : value;
}

function attributionText(value: string): string {
    return value
        .replace(/(?:https?:\/\/|www\.|(?:[a-z0-9-]+\.)?tiktok\.com\/)[^\s<>]+/gi, '')
        .replace(/@(?=[\w.])/g, '')
        .trim();
}

function sourceCaption(url: URL, post?: TikTokPost): string {
    const handle = VIDEO_PATH.exec(url.pathname)?.[1];
    const nickname = typeof post?.author?.nickname === 'string' ? attributionText(post.author.nickname) : '';
    const author = trim(nickname || handle || '', 80);
    const lines = ['🎬 Video từ TikTok', ...(author ? [`👤 Tác giả: ${author}`] : [])];
    const time = new Date(Number(post?.createTime) * 1000);
    if (Number.isFinite(time.valueOf()) && time.valueOf() > 0) {
        lines.push(`📅 Ngày đăng: ${dateFormat.format(time)}`);
    }
    if (typeof post?.video?.duration === 'number' && post.video.duration > 0) {
        lines.push(`⏱ Thời lượng: ${post.video.duration} giây`);
    }
    const music = [post?.music?.title, post?.music?.authorName].filter(
        value => typeof value === 'string' && value.trim(),
    );
    if (music.length) {
        lines.push(`🎵 Âm thanh: ${trim(attributionText(music.join(' · ')), 115)}`);
    }
    const caption = lines.join('\n');
    const description = typeof post?.desc === 'string' ? attributionText(post.desc) : '';
    return description ? `${caption}\n\nMô tả gốc: ${trim(description, 1024 - caption.length - 14)}` : caption;
}

async function download(
    source: URL,
    id: string,
    pageUrl: URL | undefined,
    signal: AbortSignal,
    allowMedia = isVideoCdn,
    trace?: (stage: string, outcome: unknown) => void,
): Promise<File> {
    const { response } = await resolveResponse(
        source,
        url => (allowMedia(url) ? url : null),
        { ...(pageUrl ? { Referer: pageUrl.href } : {}), Accept: 'video/mp4, application/octet-stream' },
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        trace,
    );
    const type = response.headers.get('Content-Type')?.split(';', 1)[0].toLowerCase();
    const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
    if (response.status === 206 && (!range || Number(range[1]) + 1 !== Number(range[2]))) {
        await response.body?.cancel();
        throw new SourceUnavailable(206);
    }
    if (
        type &&
        !['video/mp4', 'application/mp4', 'video/x-m4v', 'application/octet-stream', 'binary/octet-stream'].includes(
            type,
        )
    ) {
        await response.body?.cancel();
        throw new Error('TikTok did not return an MP4');
    }
    const video = new File(await readLimited(response, VIDEO_LIMIT), `tiktok-${id}.mp4`, { type: 'video/mp4' });
    if ((await video.slice(4, 8).text()) !== 'ftyp') {
        throw new Error('Invalid MP4');
    }
    return video;
}

async function downloadCobaltVideo(id: string, pageUrl: URL, signal: AbortSignal): Promise<File | undefined> {
    const endpoint = URL.parse(ENV.TIKTOK_COBALT_URL);
    if (!endpoint || !isHttps(endpoint) || endpoint.search || endpoint.hash) return undefined;
    endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/`;
    const tunnelPath = new URL('tunnel', endpoint).pathname;
    const isTunnel = (url: URL) => isHttps(url) && url.origin === endpoint.origin && url.pathname === tunnelPath;
    const response = await fetch(endpoint.href, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...(ENV.TIKTOK_COBALT_API_KEY ? { Authorization: `Api-Key ${ENV.TIKTOK_COBALT_API_KEY}` } : {}),
        },
        body: JSON.stringify({
            url: pageUrl.href,
            videoQuality: '720',
            downloadMode: 'auto',
            alwaysProxy: true,
            localProcessing: 'disabled',
        }),
        signal,
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new SourceUnavailable(response.status);
    }
    const result = JSON.parse(await new Blob(await readLimited(response, 32 * 1024)).text()) as {
        status?: string;
        url?: string;
    } | null;
    const tunnel = result?.status === 'tunnel' && typeof result.url === 'string' ? URL.parse(result.url) : null;
    return tunnel && isTunnel(tunnel) ? download(tunnel, id, undefined, signal, isTunnel) : undefined;
}

async function downloadBackupVideo(
    id: string,
    pageUrl: URL,
    entry: URL,
    signal: AbortSignal,
    method: 'GET' | 'POST',
    origin = BACKUP_ORIGIN,
): Promise<File> {
    const endpoint = new URL('/api/', origin);
    if (method === 'GET') endpoint.searchParams.set('url', pageUrl.href);
    const response = await fetch(endpoint.href, {
        method,
        body: method === 'POST' ? new URLSearchParams({ url: entry.href }) : undefined,
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
        redirect: 'manual',
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    });
    const retryAfter = response.headers.get('Retry-After');
    if (response.status === 429) {
        await response.body?.cancel();
        throw new BackupRateLimited(retryAfter);
    }
    if (!response.ok) {
        await response.body?.cancel();
        throw new SourceUnavailable(response.status);
    }
    const result = JSON.parse(await new Blob(await readLimited(response, 128 * 1024)).text()) as {
        code?: number;
        msg?: string;
        data?: { id?: string; wmplay?: string; wm_size?: number };
    };
    const message = typeof result.msg === 'string' ? result.msg : '';
    if (result.code !== 0 && /rate.?limit|api limit|too many requests/i.test(message)) {
        throw new BackupRateLimited(retryAfter);
    }
    const unavailable = /private|deleted|copyright|permission|forbidden|protected/i.test(message);
    if (result.code === -1 && !unavailable) throw new BackupLookupFailed();
    if (result.code !== 0 || result.data?.id !== id || typeof result.data.wmplay !== 'string' || !result.data.wmplay) {
        throw new Error('No matching watermarked video at the backup provider');
    }
    if (typeof result.data.wm_size === 'number' && result.data.wm_size > VIDEO_LIMIT) {
        throw new FileTooLarge();
    }
    return download(new URL(result.data.wmplay, origin), id, pageUrl, signal, backupMedia);
}

function officialDownloads(post: TikTokPost): URL[] {
    const addresses = [post.video?.downloadAddr, post.video?.download, post.video?.downloadAddrStruct];
    const sources = addresses.flatMap(value => {
        if (typeof value === 'string') return [value];
        if (!value || typeof value !== 'object') return [];
        const address = value as { url?: unknown; urlList?: unknown; UrlList?: unknown };
        const urls = address.urlList ?? address.UrlList;
        return [address.url, ...(Array.isArray(urls) ? urls.slice(0, 5) : [])];
    });
    return [...new Set(sources)]
        .map(value => (typeof value === 'string' ? URL.parse(value) : null))
        .filter((url): url is URL => !!url && isVideoCdn(url))
        .slice(0, 3);
}

function isTikTokRenditionEndpoint(url: URL): boolean {
    return isHttps(url) && url.origin === ORIGIN && url.pathname === '/aweme/v1/play/';
}

function publishedRenditions(post: TikTokPost): URL[] {
    const bitrates = Array.isArray(post.video?.bitrateInfo) ? post.video.bitrateInfo.slice(0, 6) : [];
    const addresses = [post.video?.PlayAddrStruct, ...bitrates.map(bitrate => bitrate?.PlayAddr)].flatMap(rendition => {
        const urls = rendition?.UrlList ?? rendition?.urlList;
        return Array.isArray(urls) ? urls.slice(0, 5) : [];
    });
    // Use only the exact endpoints advertised for this video.
    return [...new Set(addresses)]
        .map(value => (typeof value === 'string' ? URL.parse(value) : null))
        .filter((url): url is URL => !!url && isTikTokRenditionEndpoint(url))
        .slice(0, MAX_PUBLIC_RENDITIONS);
}

function temporaryFailure(error: unknown): boolean {
    if (error instanceof SourceUnavailable) {
        return error.status === 408 || error.status === 405 || (error.status !== undefined && error.status >= 500);
    }
    return (
        error instanceof BackupLookupFailed ||
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === 'TimeoutError')
    );
}

function backupRetryDelay(error: BackupRateLimited, attempt: number): number {
    const seconds = Number(error.retryAfter);
    const retryAfter = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(error.retryAfter ?? '') - Date.now();
    return Math.max(retryAfter || 0, BACKUP_RETRY_INTERVAL_MS * (attempt + 1));
}

async function downloadPublicVideo(
    post: TikTokPost,
    id: string,
    pageUrl: URL,
    entry: URL,
    trace?: (stage: string, outcome: unknown) => void,
): Promise<File | URL | undefined> {
    if (post.downloadEnabled === false || post.item_control?.can_download === false) return undefined;
    const official = officialDownloads(post);
    const verifiedDownload =
        official.length > 0 || post.downloadEnabled === true || post.item_control?.can_download === true;
    if (!verifiedDownload && post.item_control?.can_repost !== true) return undefined;

    const deadline = performance.now() + SOURCE_BUDGET_MS;
    const signal = AbortSignal.timeout(SOURCE_BUDGET_MS);
    const officialSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
    let tooLarge = false;
    let telegramSource: URL | undefined;
    let telegramRendition: URL | undefined;
    const canFetchFromTelegram =
        post.item_control?.can_repost !== false &&
        (post.item_control?.can_repost === true ||
            post.item_control?.can_download === true ||
            post.downloadEnabled === true);
    for (const address of official) {
        if (officialSignal.aborted) break;
        try {
            const file = await download(address, id, pageUrl, officialSignal);
            trace?.('official', file.size);
            return file;
        } catch (error) {
            trace?.('official', probeError(error));
            tooLarge ||= error instanceof FileTooLarge;
            if (canFetchFromTelegram && error instanceof SourceUnavailable && error.status === 403) {
                telegramSource ??= address;
            }
        }
    }
    if (verifiedDownload && post.item_control?.can_repost !== false && ENV.TIKTOK_COBALT_URL && !signal.aborted) {
        try {
            const relaySignal = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
            const video = await downloadCobaltVideo(id, pageUrl, relaySignal);
            trace?.('cobalt', video?.size ?? null);
            if (video) return video;
        } catch (error) {
            trace?.('cobalt', probeError(error));
            tooLarge ||= error instanceof FileTooLarge;
        }
    }
    // Another rendition is eligible only when this public post publishes a download address.
    const renditions =
        official.length && (post.item_control?.can_repost === true || post.item_control?.can_download === true)
            ? publishedRenditions(post)
            : [];
    const renditionSignal = AbortSignal.any([signal, AbortSignal.timeout(6_000)]);
    for (const rendition of renditions) {
        if (renditionSignal.aborted) break;
        try {
            const file = await download(
                rendition,
                id,
                pageUrl,
                renditionSignal,
                url => isTikTokRenditionEndpoint(url) || isVideoCdn(url),
                trace,
            );
            trace?.('rendition', file.size);
            return file;
        } catch (error) {
            trace?.('rendition', probeError(error));
            tooLarge ||= error instanceof FileTooLarge;
            if (
                canFetchFromTelegram &&
                error instanceof SourceUnavailable &&
                (error.status === undefined || error.status === 403 || error.status === 404)
            ) {
                telegramRendition ??= rendition;
            }
        }
    }
    let method: 'GET' | 'POST' = VIDEO_PATH.test(entry.pathname) ? 'GET' : 'POST';
    let triedAlternate = false;
    for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
        try {
            const file = await downloadBackupVideo(id, pageUrl, entry, signal, method);
            trace?.('backup ' + method, file.size);
            return file;
        } catch (error) {
            trace?.('backup ' + method, probeError(error));
            tooLarge ||= error instanceof FileTooLarge;
            if (attempt === 2) break;
            let delay = BACKUP_RETRY_INTERVAL_MS;
            if (error instanceof BackupRateLimited) {
                delay = backupRetryDelay(error, attempt);
            } else if (!triedAlternate && temporaryFailure(error)) {
                method = method === 'GET' ? 'POST' : 'GET';
                triedAlternate = true;
            } else {
                break;
            }
            if (performance.now() + delay + 750 >= deadline || signal.aborted) break;
            await new Promise<void>(resolve => setTimeout(resolve, delay));
        }
    }
    if (tooLarge) throw new FileTooLarge();
    // Telegram can fetch the advertised public file itself when the CDN rejects the Worker's request.
    return telegramRendition ?? telegramSource;
}

export async function probeTikTokDownload(entry: URL, apex = false) {
    const steps: { stage: string; outcome: unknown }[] = [];
    try {
        const { url, response } = await resolveResponse(
            entry,
            videoPage,
            { Accept: 'text/html' },
            AbortSignal.timeout(8000),
        );
        const id = VIDEO_PATH.exec(url.pathname)?.[2];
        const html = await new Blob(await readLimited(response, PAGE_LIMIT)).text();
        const post = id ? readPost(html, id) : undefined;
        if (!id || !post) return { result: 'no public post', steps };
        const author = post.author?.uniqueId;
        const page =
            typeof author === 'string' && /^[\w.]{1,50}$/.test(author)
                ? new URL(`/@${author}/video/${id}`, ORIGIN)
                : url;
        if (apex) {
            if (
                post.downloadEnabled === false ||
                post.item_control?.can_download === false ||
                post.item_control?.can_repost !== true
            ) {
                return { result: 'not eligible', steps };
            }
            try {
                const file = await downloadBackupVideo(
                    id,
                    page,
                    entry,
                    AbortSignal.timeout(12_000),
                    'POST',
                    'https://tikwm.com',
                );
                return { result: 'mp4', bytes: file.size, steps };
            } catch (error) {
                steps.push({ stage: 'backup apex', outcome: probeError(error) });
                return { result: 'no media', steps };
            }
        }
        const video = await downloadPublicVideo(post, id, page, entry, (stage, outcome) =>
            steps.push({ stage, outcome }),
        );
        return {
            result: video instanceof File ? 'mp4' : video instanceof URL ? 'telegram fetch' : 'no media',
            bytes: video instanceof File ? video.size : 0,
            steps,
        };
    } catch (error) {
        steps.push({ stage: 'public page', outcome: probeError(error) });
        return { result: 'error', steps };
    }
}

function findTikTokLink(text: string): URL | undefined {
    const urls = text.match(/https:\/\/[^\s<>]+/gi) ?? [];
    return urls
        .map(value => URL.parse(value.replace(/[)\],.!?]+$/, '')))
        .map(url => url && videoPage(url))
        .find((url): url is URL => !!url);
}

export async function handleTikTok({ message }: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    if (
        !message?.from ||
        message.from.is_bot ||
        message.sender_chat ||
        String(message.from.id) !== ENV.ADMIN_ID ||
        (message.chat.type !== 'private' && !isGroupChat(message.chat.type))
    ) {
        return null;
    }
    let video: string | File | URL | undefined = message.has_protected_content ? undefined : message.video?.file_id;
    const attachedDocument =
        !message.has_protected_content &&
        message.document &&
        (message.document.mime_type?.startsWith('video/') || /\.mp4$/i.test(message.document.file_name ?? ''))
            ? message.document.file_id
            : undefined;
    const attachedVideo = !!(video || attachedDocument);
    const directLink = findTikTokLink(message.text ?? message.caption ?? '');
    const reply = message.reply_to_message;
    const repliedLink =
        !directLink && attachedVideo && reply?.chat.id === message.chat.id && !reply.has_protected_content
            ? findTikTokLink(reply.text ?? reply.caption ?? '')
            : undefined;
    const entry = directLink ?? repliedLink;
    if (!entry) return null;

    const group = isGroupChat(message.chat.type);
    const replaceInput = group && (attachedVideo || /^https:\/\/\S+$/i.test(message.text?.trim() ?? ''));
    const destination = {
        chat_id: message.chat.id,
        message_thread_id: message.message_thread_id,
    };
    let source = entry;
    let post: TikTokPost | undefined;
    let reason =
        'Nguồn TikTok chưa trả tệp video. Anh trả lời ngay tin chứa link bằng video hoặc tệp MP4, em đăng kèm tên tác giả nha.';
    try {
        const { url, response } = await resolveResponse(
            entry,
            videoPage,
            { Accept: 'text/html' },
            AbortSignal.timeout(8000),
        );
        source = url;
        const match = VIDEO_PATH.exec(source.pathname);
        if (match) {
            const id = match[2];
            const page = await new Blob(await readLimited(response, PAGE_LIMIT)).text();
            post = readPost(page, id);
            const author = post?.author?.uniqueId;
            if (typeof author === 'string' && /^[\w.]{1,50}$/.test(author)) {
                source = new URL(`/@${author}/video/${id}`, ORIGIN);
            }
            if (!video && !attachedDocument && post) {
                video = await downloadPublicVideo(post, id, source, entry);
            }
        } else {
            await response.body?.cancel();
        }
    } catch (error) {
        if (error instanceof FileTooLarge) {
            reason = `Ui, video vượt ${VIDEO_LIMIT_MB} MB hoặc trang nguồn quá lớn. Anh gửi tệp video trực tiếp giúp em nha.`;
        }
    }
    const caption = sourceCaption(source, post);
    const api = context.apiWithGroupReplyLifetime(GROUP_REPLY_LIFETIME_MS);
    if (video || attachedDocument) {
        const sendDocument = (document: string | File) =>
            api.sendDocument({ ...destination, document, caption }).catch(() => null);
        let result = video
            ? await api
                  .sendVideo({
                      ...destination,
                      video: video instanceof URL ? video.href : video,
                      caption,
                      supports_streaming: true,
                  })
                  .catch(() => null)
            : await sendDocument(attachedDocument!);
        if (video instanceof File && result && [400, 413, 415].includes(result.status)) {
            result = await sendDocument(video);
        }
        if (result && (await telegramOK(result))) {
            if (replaceInput) await context.removeOwnerGroupInput();
            if (
                group &&
                repliedLink &&
                reply?.from?.id === message.from.id &&
                /^https:\/\/\S+$/i.test(reply.text?.trim() ?? '')
            ) {
                await api
                    .deleteMessage({ chat_id: message.chat.id, message_id: reply.message_id })
                    .catch(() => undefined);
            }
            return result;
        }
        reason =
            video instanceof URL
                ? 'Em nhận ra link rồi, nhưng Telegram chưa lấy được video từ TikTok. Anh thử lại sau nha~'
                : 'Ui, em lấy được video rồi mà Telegram chưa nhận. Anh thử gửi tệp video trực tiếp giúp em nha.';
    }
    return api.sendMessage({
        ...destination,
        text: `${reason}\n\n${caption}`,
        link_preview_options: { is_disabled: true },
    });
}
