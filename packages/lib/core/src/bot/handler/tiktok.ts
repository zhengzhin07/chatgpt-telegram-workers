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
const VIDEO_CACHE_LIMIT = 6 * 1024 * 1024;
const VIDEO_CACHE_TTL = 7 * 24 * 60 * 60;
const GROUP_REPLY_LIFETIME_MS = 60_000;
const VIDEO_PATH = /^\/@([\w.]{1,50})\/video\/(\d{15,25})\/?$/;
const PAGE_HOSTS = new Set(['www.tiktok.com', 'tiktok.com', 'm.tiktok.com']);
const SHORT_HOSTS = new Set(['vm.tiktok.com', 'vt.tiktok.com']);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const dateFormat = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' });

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
    video?: { downloadAddr?: unknown; download?: unknown; downloadAddrStruct?: unknown; duration?: number };
    music?: { title?: string; authorName?: string };
}

class FileTooLarge extends Error {}
class SourceUnavailable extends Error {
    constructor(readonly status?: number) {
        super('TikTok source unavailable');
    }
}
class BackupLookupFailed extends Error {}
type TikTokTrace = (stage: string, data: Record<string, unknown>) => void;

function traceFailure(trace: TikTokTrace | undefined, stage: string, error: unknown) {
    trace?.(stage, {
        error: error instanceof Error ? error.name : 'unknown',
        status: error instanceof SourceUnavailable ? error.status : undefined,
        limit: error instanceof FileTooLarge,
    });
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
        url = allowed(new URL(location, url));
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
    pageUrl: URL,
    signal: AbortSignal,
    allowMedia = isVideoCdn,
    trace?: TikTokTrace,
): Promise<File> {
    const { response } = await resolveResponse(
        source,
        url => (allowMedia(url) ? url : null),
        { Referer: pageUrl.href, Accept: 'video/mp4, application/octet-stream' },
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    );
    const type = response.headers.get('Content-Type')?.split(';', 1)[0].toLowerCase();
    trace?.('media-response', {
        host: source.hostname,
        status: response.status,
        type,
        length: Number(response.headers.get('Content-Length')),
    });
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

async function downloadBackupVideo(
    id: string,
    pageUrl: URL,
    entry: URL,
    signal: AbortSignal,
    method: 'GET' | 'POST',
    trace?: TikTokTrace,
): Promise<File> {
    const endpoint = new URL('/api/', BACKUP_ORIGIN);
    if (method === 'GET') endpoint.searchParams.set('url', pageUrl.href);
    const response = await fetch(endpoint.href, {
        method,
        body: method === 'POST' ? new URLSearchParams({ url: entry.href }) : undefined,
        headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
        redirect: 'manual',
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    });
    trace?.('backup-api', { method, status: response.status, type: response.headers.get('Content-Type') });
    if (!response.ok) {
        await response.body?.cancel();
        throw new SourceUnavailable(response.status);
    }
    const result = JSON.parse(await new Blob(await readLimited(response, 128 * 1024)).text()) as {
        code?: number;
        msg?: string;
        data?: { id?: string; wmplay?: string; wm_size?: number };
    };
    const published = typeof result.data?.wmplay === 'string' ? URL.parse(result.data.wmplay, BACKUP_ORIGIN) : null;
    const unavailable =
        typeof result.msg === 'string' &&
        /private|deleted|copyright|permission|forbidden|protected|rate limit/i.test(result.msg);
    const lookupError =
        typeof result.msg === 'string' && /pars|invalid|temporar|fail|try again|server/i.test(result.msg);
    trace?.('backup-result', {
        code: Number(result.code),
        matchingId: result.data?.id === id,
        mediaHost: published?.hostname,
        allowed: published ? backupMedia(published) : false,
        bytes: Number(result.data?.wm_size),
        unavailable,
        lookupError,
    });
    if (result.code === -1 && !unavailable) throw new BackupLookupFailed();
    if (result.code !== 0 || result.data?.id !== id || typeof result.data.wmplay !== 'string' || !result.data.wmplay) {
        throw new Error('No matching watermarked video at the backup provider');
    }
    if (typeof result.data.wm_size === 'number' && result.data.wm_size > VIDEO_LIMIT) {
        throw new FileTooLarge();
    }
    return download(new URL(result.data.wmplay, BACKUP_ORIGIN), id, pageUrl, signal, backupMedia, trace);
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

async function cachedTikTokVideo(id: string): Promise<File | undefined> {
    const value = await ENV.DATABASE.get(`tiktok:mp4:${id}`).catch(() => null);
    if (typeof value !== 'string') return undefined;
    try {
        if (value.length > (VIDEO_CACHE_LIMIT / 3) * 4) return undefined;
        const bytes = Uint8Array.fromBase64(value);
        if (new TextDecoder().decode(bytes.subarray(4, 8)) !== 'ftyp') return undefined;
        return new File([bytes], `tiktok-${id}.mp4`, { type: 'video/mp4' });
    } catch {
        return undefined;
    }
}

async function cacheTikTokVideo(id: string, file: File): Promise<void> {
    if (file.size > VIDEO_CACHE_LIMIT) return;
    const data = new Uint8Array(await file.arrayBuffer()).toBase64();
    await ENV.DATABASE.put(`tiktok:mp4:${id}`, data, { expirationTtl: VIDEO_CACHE_TTL }).catch(() => undefined);
}

async function downloadPublicVideo(
    post: TikTokPost,
    id: string,
    pageUrl: URL,
    entry: URL,
    trace?: TikTokTrace,
): Promise<File | undefined> {
    trace?.('eligibility', {
        downloadEnabled: post.downloadEnabled,
        controls: {
            can_download: post.item_control?.can_download,
            can_repost: post.item_control?.can_repost,
        },
        downloads: officialDownloads(post).map(url => url.hostname),
    });
    if (post.downloadEnabled === false || post.item_control?.can_download === false) return undefined;
    const official = officialDownloads(post);
    if (!official.length && post.item_control?.can_repost !== true) return undefined;

    const cached = await cachedTikTokVideo(id);
    if (cached) {
        trace?.('recent-video', { size: cached.size });
        return cached;
    }
    const signal = AbortSignal.timeout(22_000);
    const officialSignal = AbortSignal.any([signal, AbortSignal.timeout(7500)]);
    let tooLarge = false;
    for (const address of official) {
        if (officialSignal.aborted) break;
        try {
            return await download(address, id, pageUrl, officialSignal, isVideoCdn, trace);
        } catch (error) {
            traceFailure(trace, 'official-failed', error);
            tooLarge ||= error instanceof FileTooLarge;
        }
    }
    for (const method of ['GET', 'POST'] as const) {
        if (signal.aborted) break;
        try {
            return await downloadBackupVideo(id, pageUrl, entry, signal, method, trace);
        } catch (error) {
            traceFailure(trace, 'backup-failed', error);
            tooLarge ||= error instanceof FileTooLarge;
            if (!temporaryFailure(error)) break;
        }
    }
    if (tooLarge) throw new FileTooLarge();
    return undefined;
}

export async function traceTikTokSource(input: string, media?: string) {
    const stages: { stage: string; data: Record<string, unknown> }[] = [];
    const trace: TikTokTrace = (stage, data) => stages.push({ stage, data });
    try {
        const parsed = URL.parse(input);
        const entry = parsed && videoPage(parsed);
        if (!entry) return { stages, size: 0 };
        const { url, response } = await resolveResponse(
            entry,
            videoPage,
            { Accept: 'text/html' },
            AbortSignal.timeout(8000),
        );
        const match = VIDEO_PATH.exec(url.pathname);
        const html = await new Blob(await readLimited(response, PAGE_LIMIT)).text();
        const post = match && readPost(html, match[2]);
        trace('page', { status: response.status, hasPost: !!post });
        let file = post && match && (await downloadPublicVideo(post, match[2], url, entry, trace));
        if (
            !file &&
            post &&
            match &&
            post.downloadEnabled !== false &&
            post.item_control?.can_download !== false &&
            (officialDownloads(post).length || post.item_control?.can_repost === true) &&
            media
        ) {
            const published = URL.parse(media);
            if (published && backupMedia(published)) {
                file = await download(published, match[2], url, AbortSignal.timeout(12_000), backupMedia, trace);
                await cacheTikTokVideo(match[2], file);
            }
        }
        return { stages, size: file ? file.size : 0 };
    } catch (error) {
        traceFailure(trace, 'request-failed', error);
        return { stages, size: 0 };
    }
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
    const text = message.text ?? message.caption ?? '';
    const replaceLink = isGroupChat(message.chat.type) && /^https:\/\/\S+$/i.test(message.text?.trim() ?? '');
    const urls = text.match(/https:\/\/[^\s<>]+/gi) ?? [];
    const entry = urls
        .map(value => URL.parse(value.replace(/[)\],.!?]+$/, '')))
        .map(url => url && videoPage(url))
        .find(Boolean);
    if (!entry) {
        return null;
    }

    const destination = {
        chat_id: message.chat.id,
        message_thread_id: message.message_thread_id,
    };
    let source = entry;
    let post: TikTokPost | undefined;
    let video: string | File | undefined = message.has_protected_content ? undefined : message.video?.file_id;
    const attachedDocument =
        !message.has_protected_content && message.document?.mime_type?.startsWith('video/')
            ? message.document.file_id
            : undefined;
    let reason =
        'Hừm, em chưa lấy được video từ link này. Anh gửi video kèm link TikTok trong chú thích, em đăng cùng nguồn nha.';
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
            ? await api.sendVideo({ ...destination, video, caption, supports_streaming: true }).catch(() => null)
            : await sendDocument(attachedDocument!);
        if (video instanceof File && result && [400, 413, 415].includes(result.status)) {
            result = await sendDocument(video);
        }
        if (result && (await telegramOK(result))) {
            const id = VIDEO_PATH.exec(source.pathname)?.[2];
            if (video instanceof File && id) await cacheTikTokVideo(id, video).catch(() => undefined);
            if (replaceLink) await context.removeOwnerGroupInput();
            return result;
        }
        reason = 'Ui, em lấy được video rồi mà Telegram chưa nhận. Anh thử gửi tệp video trực tiếp giúp em nha.';
    }
    return api.sendMessage({
        ...destination,
        text: `${reason}\n\n${caption}`,
        link_preview_options: { is_disabled: true },
    });
}
