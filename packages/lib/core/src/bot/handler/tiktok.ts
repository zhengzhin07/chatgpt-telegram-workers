import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { isGroupChat } from '../auth';

const ORIGIN = 'https://www.tiktok.com';
const BACKUP_ORIGIN = 'https://www.tikwm.com';
const PAGE_LIMIT = 3 * 1024 * 1024;
const VIDEO_LIMIT = 20 * 1024 * 1024;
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
    item_control?: { can_repost?: boolean };
    imagePost?: unknown;
    author?: { uniqueId?: string; nickname?: string };
    video?: { downloadAddr?: string; download?: { url?: string }; duration?: number };
    music?: { title?: string; authorName?: string };
}

class FileTooLarge extends Error {}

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
            break;
        }
        url = allowed(new URL(location, url));
    }
    throw new Error('TikTok source unavailable');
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
            chunks.push(new Uint8Array(value));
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

function sourceCaption(url: URL, post?: TikTokPost): string {
    const handle = VIDEO_PATH.exec(url.pathname)?.[1];
    const author = typeof post?.author?.nickname === 'string' ? trim(post.author.nickname.trim(), 80) : '';
    const lines = [
        '🎬 Video từ TikTok',
        ...(handle
            ? [
                  `👤 Tác giả: ${author && author !== handle ? `${author} · ` : ''}@${handle}`,
                  `Trang tác giả: ${ORIGIN}/@${handle}`,
              ]
            : []),
        `🔗 Link gốc: ${url.href}`,
    ];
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
        lines.push(`🎵 Âm thanh: ${trim(music.join(' · '), 115)}`);
    }
    const caption = lines.join('\n');
    return typeof post?.desc === 'string' && post.desc.trim()
        ? `${caption}\n\nMô tả gốc: ${trim(post.desc.trim(), 1024 - caption.length - 14)}`
        : caption;
}

async function download(source: URL, id: string, pageUrl: URL, allowMedia = isVideoCdn): Promise<File> {
    const { response } = await resolveResponse(
        source,
        url => (allowMedia(url) ? url : null),
        { Referer: pageUrl.href },
        AbortSignal.timeout(10_000),
    );
    const type = response.headers.get('Content-Type')?.split(';', 1)[0].toLowerCase();
    if (type !== 'video/mp4' && type !== 'application/octet-stream') {
        await response.body?.cancel();
        throw new Error('TikTok did not return an MP4');
    }
    const video = new File(await readLimited(response, VIDEO_LIMIT), `tiktok-${id}.mp4`, { type: 'video/mp4' });
    if ((await video.slice(4, 8).text()) !== 'ftyp') {
        throw new Error('Invalid MP4');
    }
    return video;
}

async function downloadBackupVideo(id: string, pageUrl: URL): Promise<File> {
    const endpoint = new URL('/api/', BACKUP_ORIGIN);
    endpoint.searchParams.set('url', pageUrl.href);
    const response = await fetch(endpoint.href, {
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error('TikTok backup provider unavailable');
    }
    const result = JSON.parse(await new Blob(await readLimited(response, 128 * 1024)).text()) as {
        code?: number;
        data?: { id?: string; wmplay?: string; wm_size?: number };
    };
    if (result.code !== 0 || result.data?.id !== id || typeof result.data.wmplay !== 'string' || !result.data.wmplay) {
        throw new Error('No matching watermarked video at the backup provider');
    }
    if (typeof result.data.wm_size === 'number' && result.data.wm_size > VIDEO_LIMIT) {
        throw new FileTooLarge();
    }
    return download(new URL(result.data.wmplay, BACKUP_ORIGIN), id, pageUrl, backupMedia);
}

async function downloadPublicVideo(post: TikTokPost, id: string, pageUrl: URL): Promise<File | undefined> {
    const source = post.video?.downloadAddr || post.video?.download?.url;
    const official = typeof source === 'string' ? URL.parse(source) : null;
    if (official && isVideoCdn(official)) {
        try {
            return await download(official, id, pageUrl);
        } catch (error) {
            if (error instanceof FileTooLarge) {
                throw error;
            }
        }
        return downloadBackupVideo(id, pageUrl);
    }
    // Some public posts allow reposting but omit a download URL in their page data.
    if (post.item_control?.can_repost === true) {
        return downloadBackupVideo(id, pageUrl);
    }
    return undefined;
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
        reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
    };
    let source = entry;
    let post: TikTokPost | undefined;
    let video: string | File | undefined = message.has_protected_content ? undefined : message.video?.file_id;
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
            if (!video && post) {
                video = await downloadPublicVideo(post, id, source);
            }
        } else {
            await response.body?.cancel();
        }
    } catch (error) {
        if (error instanceof FileTooLarge) {
            reason = 'Ui, video vượt 20 MB hoặc trang nguồn quá lớn nên em chưa mang qua được nha.';
        }
    }
    const caption = sourceCaption(source, post);
    const api = context.apiWithGroupReplyLifetime(GROUP_REPLY_LIFETIME_MS);
    if (video) {
        const result = await api
            .sendVideo({
                ...destination,
                reply_parameters: replaceLink ? undefined : destination.reply_parameters,
                video,
                caption,
                supports_streaming: true,
            })
            .catch(() => null);
        if (result?.ok) {
            if (
                replaceLink &&
                (
                    (await result
                        .clone()
                        .json()
                        .catch(() => null)) as { ok?: boolean } | null
                )?.ok
            ) {
                await context.removeOwnerGroupInput();
            }
            return result;
        }
        reason = 'Ui, Telegram chưa nhận video. Em để link gốc bên dưới cho anh xem nha.';
    }
    return api.sendMessage({
        ...destination,
        text: `${reason}\n\n${caption}`,
        link_preview_options: { is_disabled: true },
    });
}
