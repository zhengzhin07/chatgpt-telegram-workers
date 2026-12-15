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
const BACKUP_POST = 'https://www.tikwm.com/api/';
const BACKUP_CDN = 'https://api16-normal-useast5.tiktokv.us/video/play';
const BACKUP_MEDIA = 'https://v45-lite.tiktokcdn-us.com/video.mp4';
const PUBLIC_RENDITION = 'https://www.tiktok.com/aweme/v1/play/?video_id=example';
const SMALLER_RENDITION = 'https://www.tiktok.com/aweme/v1/play/?video_id=smaller';
const RENDITION_CDN = 'https://v19-web-newkey.tiktokcdn.com/video.mp4';
const COBALT = 'https://cobalt.example.test/';
const TUNNEL = `${COBALT}tunnel?token=test`;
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

function fixture(web: (url: string, options: RequestInit) => Response, videoAccepted = true, documentAccepted = true) {
    const storedVideos = new Map<string, string>();
    ENV.merge({
        TELEGRAM_TOKEN: TOKEN,
        ADMIN_ID: OWNER,
        TIKTOK_COBALT_URL: '',
        TIKTOK_COBALT_API_KEY: '',
        DATABASE: {
            async get(key: string) {
                return key === GLOBAL_CONFIG_KEY
                    ? JSON.stringify({ settings: { allowAllUsers: true } })
                    : (storedVideos.get(key) ?? null);
            },
            async put(key: string, value: string) {
                storedVideos.set(key, value);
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
            if ((method === 'sendVideo' && !videoAccepted) || (method === 'sendDocument' && !documentAccepted)) {
                return Response.json({ ok: false }, { status: 400 });
            }
            return Response.json({ ok: true, result: { message_id: 50 } });
        }
        requests.push(url);
        expect(opts.redirect).toBe('manual');
        return web(url, opts);
    });
    return {
        requests,
        telegram,
        storedVideos,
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

it('uses a configured Cobalt tunnel for an eligible TikTok video without storing the MP4', async () => {
    const bot = fixture((url, request) => {
        if (url === PAGE) return page();
        if (url === CDN) return new Response(null, { status: 403 });
        if (url === COBALT) {
            expect(request.method).toBe('POST');
            expect(new Headers(request.headers).get('Authorization')).toBe('Api-Key test-key');
            expect(JSON.parse(String(request.body))).toMatchObject({
                url: PAGE,
                downloadMode: 'auto',
                alwaysProxy: true,
                localProcessing: 'disabled',
            });
            return Response.json({ status: 'tunnel', url: TUNNEL });
        }
        expect(url).toBe(TUNNEL);
        expect(new Headers(request.headers).has('Authorization')).toBe(false);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    ENV.merge({ TIKTOK_COBALT_URL: COBALT, TIKTOK_COBALT_API_KEY: 'test-key' });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, COBALT, TUNNEL]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);
    expect(bot.storedVideos.size).toBe(0);
});

it('keeps foreign relay responses and restricted TikTok posts out of Cobalt downloads', async () => {
    const bot = fixture(url => {
        if (url === PAGE) return page();
        if (url === CDN) return new Response(null, { status: 403 });
        if (url === COBALT) return Response.json({ status: 'tunnel', url: 'https://unexpected.test/tunnel' });
        expect(url).toBe(BACKUP);
        return Response.json({ code: -2 });
    });
    ENV.merge({ TIKTOK_COBALT_URL: COBALT });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, COBALT, BACKUP]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendMessage']);

    const restricted = fixture(() => page({ item_control: { can_download: false, can_repost: true } }));
    ENV.merge({ TIKTOK_COBALT_URL: COBALT });
    await restricted.send(PAGE);
    expect(restricted.requests).toEqual([PAGE]);
    expect(restricted.telegram.map(call => call.method)).toEqual(['sendMessage']);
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
    expect(form.get('reply_parameters')).toBeNull();
    const caption = String(form.get('caption'));
    for (const detail of ['Tác giả: Tác giả thử', 'Ngày đăng:', '12 giây', 'Nhạc gốc · Jane', 'Mô tả gốc: Video thử']) {
        expect(caption).toContain(detail);
    }
    expect(caption).not.toMatch(/https?:|@creator|Link gốc|Trang tác giả/);
    expect(caption.length).toBeLessThanOrEqual(1024);
});

it('sends attribution without downloading a playback URL if the creator has no public download', async () => {
    const bot = fixture(() => page({ video: { PlayAddrStruct: { UrlList: [PUBLIC_RENDITION] } } }, ''));
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendMessage']);
    expect(bot.telegram[0].body).toMatchObject({ text: expect.stringContaining('Tác giả: Tác giả thử') });
    expect(bot.telegram[0].body).not.toHaveProperty('reply_parameters');
    expect(bot.telegram[0].body).toMatchObject({ text: expect.not.stringContaining(PAGE) });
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
    expect(String((bot.telegram[0].body as FormData).get('caption'))).not.toContain(PAGE);
});

it('lets Telegram fetch the official public download if the Worker receives a CDN 403 and the backup fails', async () => {
    const bot = fixture(url => {
        if (url === SHORT) return new Response(null, { status: 302, headers: { Location: PAGE } });
        if (url === PAGE) return page({ item_control: { can_repost: true } });
        if (url === CDN) return new Response(null, { status: 403 });
        expect(url).toBe(BACKUP_POST);
        return Response.json({ code: -2 });
    });
    const scheduleGroupReplyDeletion = vi.fn(async () => {});
    const tasks: Promise<unknown>[] = [];
    await bot.send(SHORT, OWNER, {}, task => void tasks.push(task), { scheduleGroupReplyDeletion });
    await Promise.all(tasks);

    expect(bot.requests).toEqual([SHORT, PAGE, CDN, BACKUP_POST]);
    expect(bot.telegram).toMatchObject([
        {
            method: 'sendVideo',
            body: {
                video: CDN,
                chat_id: GROUP.id,
                message_thread_id: 3,
                caption: expect.stringContaining('Tác giả: Tác giả thử'),
            },
        },
        { method: 'deleteMessage', body: { chat_id: GROUP.id, message_id: 14 } },
    ]);
    expect((bot.telegram[0].body as { caption: string }).caption).not.toContain(PAGE);
    expect(scheduleGroupReplyDeletion).toHaveBeenCalledExactlyOnceWith({
        chatId: GROUP.id,
        messageId: 50,
        apiDomain: 'https://api.telegram.org',
        deleteAt: expect.any(Number),
    });
    expect(bot.storedVideos.size).toBe(0);
});

it('keeps the original link if Telegram also fails to fetch the public file', async () => {
    const bot = fixture(url => {
        if (url === PAGE) return page({ downloadEnabled: true });
        if (url === CDN) return new Response(null, { status: 403 });
        expect(url).toBe(BACKUP);
        return Response.json({ code: -2 });
    }, false);
    await bot.send(PAGE);
    expect(bot.telegram).toMatchObject([
        { method: 'sendVideo', body: { video: CDN } },
        { method: 'sendMessage', body: { text: expect.stringContaining('Telegram chưa lấy được video từ TikTok') } },
    ]);
});

it('posts a watermarked video from a short link when TikTok allows reposting but omits its download URL', async () => {
    const bot = fixture((url, request) => {
        if (url === SHORT) return new Response(null, { status: 301, headers: { Location: PAGE } });
        if (url === PAGE) return page({ item_control: { can_repost: true } }, '');
        if (url === BACKUP_POST) {
            expect(request.method).toBe('POST');
            expect(String(request.body)).toBe(new URLSearchParams({ url: SHORT }).toString());
            return Response.json({ code: 0, data: { id: ID, wmplay: BACKUP_CDN } });
        }
        expect(url).toBe(BACKUP_CDN);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 0, 0, 0, 0]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    await bot.send(SHORT, OWNER, { message_thread_id: undefined });
    expect(bot.requests).toEqual([SHORT, PAGE, BACKUP_POST, BACKUP_CDN]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);
    const form = bot.telegram[0].body as FormData;
    expect(String(form.get('caption'))).not.toContain(PAGE);
    expect(form.get('reply_parameters')).toBeNull();
    expect(form.get('message_thread_id')).toBeNull();
    expect(bot.telegram[1].body).toEqual({ chat_id: GROUP.id, message_id: 14 });
});

it('queues Apify only after the normal sources fail and keeps the original group message', async () => {
    const bot = fixture(url => {
        if (url === SHORT) return new Response(null, { status: 302, headers: { Location: PAGE } });
        if (url === PAGE) return page({ item_control: { can_repost: true } }, '');
        expect(url).toBe(BACKUP_POST);
        return Response.json({ code: -2 });
    });
    const scheduleTikTokDownload = vi.fn(async () => {});
    await bot.send(SHORT, OWNER, {}, undefined, { scheduleTikTokDownload });
    expect(scheduleTikTokDownload).toHaveBeenCalledExactlyOnceWith({
        source: PAGE,
        videoId: ID,
        caption: expect.stringContaining('Tác giả: Tác giả thử'),
        chatId: GROUP.id,
        messageId: 14,
        threadId: 3,
        apiDomain: 'https://api.telegram.org',
        group: true,
        replaceInput: true,
    });
    expect(bot.telegram).toEqual([]);
    expect(bot.storedVideos.size).toBe(0);
});

it('skips Apify when the creator disabled downloads', async () => {
    const bot = fixture(() => page({ item_control: { can_repost: true, can_download: false } }));
    const scheduleTikTokDownload = vi.fn(async () => {});
    await bot.send(PAGE, OWNER, {}, undefined, { scheduleTikTokDownload });
    expect(scheduleTikTokDownload).not.toHaveBeenCalled();
    expect(bot.requests).toEqual([PAGE]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendMessage']);
});

it('sends the downloaded MP4 as a file if Telegram rejects video delivery', async () => {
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
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'sendDocument', 'deleteMessage']);
    const document = bot.telegram[1].body as FormData;
    expect(document.get('document')).toMatchObject({ name: `tiktok-${ID}.mp4`, type: 'video/mp4' });
    expect(document.get('reply_parameters')).toBeNull();
    expect(String(document.get('caption'))).toContain('Tác giả: Tác giả thử');
});

it('leaves the input in the group if Telegram rejects both delivery methods and omits its quote', async () => {
    const bot = fixture(
        url =>
            url === PAGE
                ? page()
                : new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
                      headers: { 'Content-Type': 'video/mp4' },
                  }),
        false,
        false,
    );
    await bot.send(PAGE);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'sendDocument', 'sendMessage']);
    expect(bot.telegram.at(-1)?.body).not.toHaveProperty('reply_parameters');
    expect(bot.telegram.at(-1)?.body).toMatchObject({ text: expect.not.stringContaining(PAGE) });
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
        {
            method: 'sendVideo',
            body: { video: 'user-video', caption: expect.stringContaining('Tác giả: Tác giả thử') },
        },
        { method: 'deleteMessage', body: { chat_id: GROUP.id, message_id: 14 } },
    ]);
});

it('uses the published TikTok rendition after a failed download for a public shareable post', async () => {
    const bot = fixture(url => {
        if (url === PAGE) {
            return page({
                item_control: { can_repost: true },
                video: { downloadAddr: CDN, PlayAddrStruct: { UrlList: [PUBLIC_RENDITION] } },
            });
        }
        if (url === CDN) return new Response(null, { status: 403 });
        if (url === PUBLIC_RENDITION) {
            return new Response(null, { status: 302, headers: { Location: RENDITION_CDN } });
        }
        expect(url).toBe(RENDITION_CDN);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, PUBLIC_RENDITION, RENDITION_CDN]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);
    expect(bot.storedVideos.size).toBe(0);
});

it('uses another advertised rendition when TikTok redirects the first one to its 404 page', async () => {
    const bot = fixture(url => {
        if (url === PAGE) {
            return page({
                item_control: { can_repost: true },
                video: {
                    downloadAddr: CDN,
                    PlayAddrStruct: { UrlList: [PUBLIC_RENDITION] },
                    bitrateInfo: [{ PlayAddr: { UrlList: [PUBLIC_RENDITION, SMALLER_RENDITION] } }],
                },
            });
        }
        if (url === CDN) return new Response(null, { status: 403 });
        if (url === PUBLIC_RENDITION) return new Response(null, { status: 302, headers: { Location: '/404' } });
        expect(url).toBe(SMALLER_RENDITION);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, PUBLIC_RENDITION, SMALLER_RENDITION]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);
    expect((bot.telegram[0].body as FormData).get('video')).toMatchObject({ type: 'video/mp4' });
});

it('gives Telegram the advertised playback endpoint if it could not be fetched by the Worker', async () => {
    const bot = fixture(url => {
        if (url === PAGE) {
            return page({
                item_control: { can_repost: true },
                video: { downloadAddr: CDN, PlayAddrStruct: { UrlList: [PUBLIC_RENDITION] } },
            });
        }
        if (url === CDN) return new Response(null, { status: 403 });
        if (url === PUBLIC_RENDITION) return new Response(null, { status: 302, headers: { Location: '/404' } });
        expect(url).toBe(BACKUP);
        return Response.json({ code: -2 });
    });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, PUBLIC_RENDITION, BACKUP]);
    expect(bot.telegram).toMatchObject([
        { method: 'sendVideo', body: { video: PUBLIC_RENDITION } },
        { method: 'deleteMessage', body: { chat_id: GROUP.id, message_id: 14 } },
    ]);
});

it('reposts an attached video in reply to the original link without re-downloading media', async () => {
    const bot = fixture(url => {
        expect(url).toBe(PAGE);
        return page();
    });
    await bot.send('', OWNER, {
        text: undefined,
        reply_to_message: {
            date: 1_700_000_000,
            chat: GROUP,
            message_id: 10,
            text: PAGE,
            from: { id: OWNER, is_bot: false, first_name: 'Chủ bot' },
        },
        video: { file_id: 'attached-video', file_unique_id: 'video-id', width: 480, height: 720, duration: 12 },
    });
    expect(bot.requests).toEqual([PAGE]);
    expect(bot.telegram).toMatchObject([
        {
            method: 'sendVideo',
            body: {
                video: 'attached-video',
                message_thread_id: 3,
                caption: expect.stringContaining('Tác giả: Tác giả thử'),
            },
        },
        { method: 'deleteMessage', body: { chat_id: GROUP.id, message_id: 14 } },
        { method: 'deleteMessage', body: { chat_id: GROUP.id, message_id: 10 } },
    ]);
    expect(bot.telegram[0].body).not.toHaveProperty('reply_parameters');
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
                  headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(46 * 1024 * 1024) },
              }),
    );
    await largeVideo.send(PAGE);
    expect(largeVideo.requests).toEqual([PAGE, CDN, BACKUP]);
    expect(largeVideo.telegram[0]).toMatchObject({
        method: 'sendMessage',
        body: { text: expect.stringContaining('45 MB') },
    });
});

it('tries another official download after a partial response and strips pasted source and account links', async () => {
    const alternate = 'https://v16m.tiktokcdn-us.com/alternate.mp4';
    const bot = fixture(url => {
        if (url === PAGE)
            return page({
                desc: `Chào mọi người ${PAGE} @creator`,
                video: { downloadAddrStruct: { UrlList: [CDN, alternate] } },
            });
        if (url === CDN)
            return new Response('partial', {
                status: 206,
                headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-6/999' },
            });
        expect(url).toBe(alternate);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
            headers: { 'Content-Type': 'binary/octet-stream' },
        });
    });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, alternate]);
    const caption = String((bot.telegram[0].body as FormData).get('caption'));
    expect(caption).toContain('Tác giả: Tác giả thử');
    expect(caption).not.toMatch(/https?:|@creator|Link gốc|Trang tác giả/);
});

it('retries a transient backup outage but skips videos with downloads explicitly disabled', async () => {
    const bot = fixture((url, request) => {
        if (url === PAGE) return page();
        if (url === CDN) return new Response(null, { status: 403 });
        if (url === BACKUP) return new Response(null, { status: 503 });
        if (url === BACKUP_POST) {
            expect(request.method).toBe('POST');
            expect(String(request.body)).toBe(new URLSearchParams({ url: PAGE }).toString());
            return Response.json({ code: 0, data: { id: ID, wmplay: BACKUP_CDN } });
        }
        expect(url).toBe(BACKUP_CDN);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, CDN, BACKUP, BACKUP_POST, BACKUP_CDN]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);

    const restricted = fixture(() => page({ item_control: { can_repost: true, can_download: false } }));
    await restricted.send(PAGE);
    expect(restricted.requests).toEqual([PAGE]);
    expect(restricted.telegram.map(call => call.method)).toEqual(['sendMessage']);
});

it('paces a short-link retry when the backup reports a per-second limit in a successful HTTP response', async () => {
    const attempts: number[] = [];
    const bot = fixture((url, request) => {
        if (url === SHORT) return new Response(null, { status: 302, headers: { Location: PAGE } });
        if (url === PAGE) return page({ item_control: { can_repost: true } }, '');
        if (url === BACKUP_POST) {
            expect(String(request.body)).toBe(new URLSearchParams({ url: SHORT }).toString());
            attempts.push(performance.now());
            return attempts.length === 1
                ? Response.json({ code: -1, msg: 'Free Api Limit: 1 request/second.' })
                : Response.json({ code: 0, data: { id: ID, wmplay: BACKUP_CDN } });
        }
        expect(url).toBe(BACKUP_CDN);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    await bot.send(SHORT);
    expect(bot.requests).toEqual([SHORT, PAGE, BACKUP_POST, BACKUP_POST, BACKUP_CDN]);
    expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(1000);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);
    expect(bot.storedVideos.size).toBe(0);
});

it('honors an HTTP 429 Retry-After value that exceeds the remaining request time', async () => {
    const bot = fixture(url => {
        if (url === PAGE) return page({ item_control: { can_repost: true } }, '');
        expect(url).toBe(BACKUP);
        return new Response(null, { status: 429, headers: { 'Retry-After': '120' } });
    });
    await bot.send(PAGE);
    expect(bot.requests).toEqual([PAGE, BACKUP]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendMessage']);
});

it('downloads the clip for each send without storing or reading an old MP4 copy', async () => {
    let restricted = false;
    const bot = fixture((url, request) => {
        if (url === SHORT) return new Response(null, { status: 301, headers: { Location: PAGE } });
        if (url === PAGE) return page({ privateItem: restricted });
        if (url === CDN) return new Response(null, { status: 403 });
        if (url === BACKUP_POST) {
            expect(String(request.body)).toBe(new URLSearchParams({ url: SHORT }).toString());
            return Response.json({ code: -1, msg: 'Video lookup error' });
        }
        if (url === BACKUP) return Response.json({ code: 0, data: { id: ID, wmplay: BACKUP_CDN } });
        expect(url).toBe(BACKUP_CDN);
        return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
            headers: { 'Content-Type': 'video/mp4' },
        });
    });
    const legacyKey = `tiktok:mp4:${ID}`;
    bot.storedVideos.set(legacyKey, 'AAAAIGZ0eXA=');
    await bot.send(SHORT);
    expect(bot.requests).toEqual([SHORT, PAGE, CDN, BACKUP_POST, BACKUP, BACKUP_CDN]);
    bot.requests.length = 0;
    bot.telegram.length = 0;
    await bot.send(SHORT);
    expect(bot.requests).toEqual([SHORT, PAGE, CDN, BACKUP_POST, BACKUP, BACKUP_CDN]);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendVideo', 'deleteMessage']);
    expect([...bot.storedVideos.entries()]).toEqual([[legacyKey, 'AAAAIGZ0eXA=']]);
    restricted = true;
    bot.telegram.length = 0;
    await bot.send(SHORT);
    expect(bot.telegram.map(call => call.method)).toEqual(['sendMessage']);
});
