import type * as Telegram from 'telegram-bot-api-types';
import { ENV, GLOBAL_CONFIG_KEY } from '@chatgpt-telegram-workers/config';
import { afterEach, expect, it, vi } from 'vitest';
import type { BotUpdateServices, WaitUntil } from '../context';
import { handleUpdate } from './index';

const TOKEN = '123:TEST';
const OWNER = 1001;
const ID = '7039716639834656002';
const PAGE = `https://www.tiktok.com/@creator/video/${ID}`;
const SHORT = 'https://vt.tiktok.com/example/';
const CDN = 'https://v16-webapp-prime.tiktok.com/video.mp4';
const BACKUP = `https://www.tikwm.com/api/?url=${encodeURIComponent(PAGE)}`;
const BACKUP_CDN = 'https://api16-normal-useast5.tiktokv.us/video/play';
const BACKUP_MEDIA = 'https://v45-lite.tiktokcdn-us.com/video.mp4';
const GROUP: Telegram.Chat = { id: -1001441, type: 'supergroup', title: 'Nhóm thử' };

function page(overrides: Record<string, unknown> = {}, downloadAddr = CDN) {
    const data = {
        __DEFAULT_SCOPE__: {
            'webapp.video-detail': {
                statusCode: 0,
                itemInfo: {
                    itemStruct: {
                        id: ID,
                        desc: `Video thử ${'🥰'.repeat(600)}`,
                        createTime: '1682884800',
                        author: { uniqueId: 'creator', nickname: 'Tác giả thử' },
                        music: { title: 'Nhạc gốc', authorName: 'Jane' },
                        video: { downloadAddr, playAddr: 'https://v16-webapp-prime.tiktok.com/play.mp4', duration: 12 },
                        ...overrides,
                    },
                },
            },
        },
    };
    return new Response(
        `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script>`,
    );
}

function fixture(web: (url: string) => Response, videoAccepted = true) {
    ENV.merge({
        TELEGRAM_TOKEN: TOKEN,
        ADMIN_ID: OWNER,
        DATABASE: {
            async get(key: string) {
                return key === GLOBAL_CONFIG_KEY ? JSON.stringify({ settings: { allowAllUsers: true } }) : null;
            },
            async list() {
                return { list_complete: true, keys: [] };
            },
        },
    });
    const requests: string[] = [];
    const telegram: { method: string; body: FormData | Record<string, unknown> }[] = [];
    vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
        if (url.startsWith('https://api.telegram.org/')) {
            const method = url.split('/').at(-1)!;
            telegram.push({
                method,
                body:
                    opts.body instanceof FormData
                        ? opts.body
                        : (JSON.parse(String(opts.body)) as Record<string, unknown>),
            });
            if (method === 'sendVideo' && !videoAccepted) {
                return Response.json({ ok: false }, { status: 400 });
            }
            return Response.json({ ok: true, result: { message_id: 50 } });
        }
        requests.push(url);
        expect(opts.redirect).toBe('manual');
        return web(url);
    });
    return {
        requests,
        telegram,
        async send(
            text: string,
            userId = OWNER,
            details: Partial<Telegram.Message> = {},
            waitUntil?: WaitUntil,
            services?: BotUpdateServices,
        ) {
            await ENV.loadConfig(true);
            await handleUpdate(
                TOKEN,
                {
                    update_id: 1,
                    message: {
                        message_id: 14,
                        date: 1_700_000_000,
                        message_thread_id: 3,
                        chat: GROUP,
                        from: { id: userId, is_bot: false, first_name: 'Người gửi' },
                        text,
                        ...details,
                    },
                },
                waitUntil,
                services,
            );
        },
    };
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('schedules TikTok group replies for one minute and leaves private TikTok replies unscheduled', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.now();
    const bot = fixture(() => page({}, ''));
    const scheduleGroupReplyDeletion = vi.fn(async () => {});
    const tasks: Promise<unknown>[] = [];
    const waitUntil: WaitUntil = task => void tasks.push(task);
    const services = { scheduleGroupReplyDeletion };
    await bot.send(PAGE, OWNER, {}, waitUntil, services);
    await bot.send(PAGE, OWNER, { chat: { id: OWNER, type: 'private', first_name: 'Chủ bot' } }, waitUntil, services);
    await Promise.all(tasks);
    expect(scheduleGroupReplyDeletion).toHaveBeenCalledExactlyOnceWith({
        chatId: GROUP.id,
        messageId: 50,
        apiDomain: 'https://api.telegram.org',
        deleteAt: now + 60_000,
    });
});

it('resolves a short share link and posts the MP4 with source attribution in the original group topic', async () => {
    const bot = fixture(url => {
        if (url === SHORT) {
            return new Response(null, { status: 302, headers: { Location: `${PAGE}?share_ref=123` } });
        }
        if (url === PAGE) {
            return page();
        }
        expect(url).toBe(CDN);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 0, 0, 0, 0]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    await bot.send(`Xem clip này ${SHORT}?share_ref=abc`);
    expect(bot.requests).toEqual([SHORT, PAGE, CDN]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo']);
    const form = bot.telegram[0].body as FormData;
    expect(form.get('video')).toMatchObject({ name: `tiktok-${ID}.mp4`, type: 'video/mp4' });
    expect(form.get('chat_id')).toBe(String(GROUP.id));
    expect(form.get('message_thread_id')).toBe('3');
    expect(JSON.parse(String(form.get('reply_parameters')))).toMatchObject({ message_id: 14 });
    const caption = String(form.get('caption'));
    for (const detail of [
        'Tác giả thử · @creator',
        PAGE,
        'Ngày đăng:',
        '12 giây',
        'Nhạc gốc · Jane',
        'Mô tả gốc: Video thử',
    ]) {
        expect(caption).toContain(detail);
    }
    expect(caption.length).toBeLessThanOrEqual(1024);
});

it('sends attribution without downloading a playback URL if the creator has no public download', async () => {
    const bot = fixture(() => page({}, ''));
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendMessage']);
    expect(bot.telegram[0]).toMatchObject({ method: 'sendMessage', body: { text: expect.stringContaining(PAGE) } });
    expect(bot.telegram[0].body).toMatchObject({ text: expect.stringContaining('Tác giả thử · @creator') });
});

it('posts the watermarked video when the public TikTok download is denied by its first CDN', async () => {
    const bot = fixture(url => {
        if (url === PAGE) return page();
        if (url === CDN) return new Response(null, { status: 403 });
        if (url === BACKUP)
            return Response.json({
                code: 0,
                data: {
                    id: ID,
                    wmplay: BACKUP_CDN,
                    play: 'https://untrusted.test/no-watermark.mp4',
                    wm_size: 12,
                },
            });
        if (url === BACKUP_CDN) return new Response(null, { status: 302, headers: { Location: BACKUP_MEDIA } });
        expect(url).toBe(BACKUP_MEDIA);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 0, 0, 0, 0]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, BACKUP, BACKUP_CDN, BACKUP_MEDIA]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);
    expect(String((bot.telegram[0].body as FormData).get('caption'))).toContain(PAGE);
});

it('posts a watermarked video from a short link when TikTok allows reposting but omits its download URL', async () => {
    const bot = fixture(url => {
        if (url === SHORT) return new Response(null, { status: 301, headers: { Location: PAGE } });
        if (url === PAGE) return page({ item_control: { can_repost: true } }, '');
        if (url === BACKUP) return Response.json({ code: 0, data: { id: ID, wmplay: BACKUP_CDN } });
        expect(url).toBe(BACKUP_CDN);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 0, 0, 0, 0]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    await bot.send(SHORT, OWNER, { message_thread_id: undefined });
    expect(bot.requests).toEqual([SHORT, PAGE, BACKUP, BACKUP_CDN]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);
    const form = bot.telegram[0].body as FormData;
    expect(String(form.get('caption'))).toContain(PAGE);
    expect(form.get('reply_parameters')).toBeNull();
    expect(form.get('message_thread_id')).toBeNull();
    expect(bot.telegram[1].body).toEqual({ chat_id: GROUP.id, message_id: 14 });
});

it('keeps the original TikTok link when Telegram rejects the video upload', async () => {
    const bot = fixture(
        url =>
            url === PAGE
                ? page()
                : new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
                      headers: { 'Content-Type': 'video/mp4' },
                  }),
        false,
    );
    await bot.send(PAGE);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'sendMessage']);
    expect(bot.telegram.at(-1)?.body).toMatchObject({ reply_parameters: { message_id: 14 } });
});

it('does not send another video when the backup provider returns a different video ID', async () => {
    const bot = fixture(url => {
        if (url === PAGE) return page();
        if (url === CDN) return new Response(null, { status: 403 });
        expect(url).toBe(BACKUP);
        return Response.json({ code: 0, data: { id: 'dubious-id', wmplay: BACKUP_CDN } });
    });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, BACKUP]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendMessage']);
});

it('can attach source information to a video supplied by the owner when TikTok does not provide a download', async () => {
    const bot = fixture(() => page({}, ''));
    await bot.send('', OWNER, {
        text: undefined,
        caption: PAGE,
        video: { file_id: 'user-video', file_unique_id: 'user-unique', width: 480, height: 720, duration: 12 },
    });
    expect(bot.requests).toEqual([PAGE]);
    expect(bot.telegram).toMatchObject([
        { method: 'sendVideo', body: { video: 'user-video', caption: expect.stringContaining(PAGE) } },
    ]);
});

it('ignores links from other members and never follows a redirect outside of TikTok', async () => {
    const bot = fixture(
        () => new Response(null, { status: 302, headers: { Location: 'https://private.test/video.mp4' } }),
    );
    await bot.send(PAGE, OWNER + 1);
    expect(bot.requests).toEqual([]);
    expect(bot.telegram).toEqual([]);
    await bot.send(SHORT);
    expect(bot.requests).toEqual([SHORT]);
    expect(bot.telegram[0]).toMatchObject({ method: 'sendMessage' });
});

it('skips private posts and bounds video size before uploading', async () => {
    const privatePage = fixture(() => page({ privateItem: true, item_control: { can_repost: true } }));
    await privatePage.send(PAGE);
    expect(privatePage.requests).toEqual([PAGE]);
    expect(privatePage.telegram[0].body).toMatchObject({ text: expect.not.stringContaining('Tác giả thử') });

    const largeVideo = fixture(url =>
        url === PAGE
            ? page()
            : new Response('', {
                  headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(21 * 1024 * 1024) },
              }),
    );
    await largeVideo.send(PAGE);
    expect(largeVideo.requests).toEqual([PAGE, CDN]);
    expect(largeVideo.telegram[0]).toMatchObject({
        method: 'sendMessage',
        body: { text: expect.stringContaining('20 MB') },
    });
});
