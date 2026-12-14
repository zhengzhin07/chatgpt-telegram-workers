import type * as Telegram from 'telegram-bot-api-types';
import { ENV, GLOBAL_CONFIG_KEY } from '@chatgpt-telegram-workers/config';
import { afterEach, expect, it, vi } from 'vitest';
import { handleUpdate } from './index';

const TOKEN = '123:TOOLKIT';
const OWNER = 501;
const VISITOR = 502;
const GROUP: Telegram.Chat = { id: -100555, type: 'supergroup', title: 'Tiện ích' };

function fixture() {
    const db = new Map<string, string>([
        [
            GLOBAL_CONFIG_KEY,
            JSON.stringify({ settings: { allowAllUsers: true, donatePayPalUrl: 'https://paypal.me/example' } }),
        ],
    ]);
    ENV.merge({
        ADMIN_ID: OWNER,
        TELEGRAM_TOKEN: TOKEN,
        DATABASE: {
            get: async (key: string) => db.get(key),
            put: async (key: string, value: string) => {
                db.set(key, value);
            },
            delete: async (key: string) => {
                db.delete(key);
            },
            list: async ({ prefix }: { prefix: string }) => ({
                keys: [...db.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })),
                list_complete: true,
            }),
        },
    });
    const calls: { method: string; body: Record<string, any> | FormData }[] = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL, init?: RequestInit) => {
            const url = new URL(input);
            if (url.hostname === 'itunes.apple.com') {
                expect(url.searchParams.get('country')).toBe('VN');
                return Response.json({
                    results: [
                        {
                            trackId: 1523682319,
                            trackName: 'Widgetsmith',
                            minimumOsVersion: '15.0',
                            version: '9.1',
                            formattedPrice: 'Free',
                        },
                    ],
                });
            }
            if (url.href === 'https://developer.apple.com/news/releases/rss/releases.rss') {
                return new Response(`<rss><channel>
                    <item><title><![CDATA[iOS 27.3 RC (24C65)]]></title><link>https://developer.apple.com/news/releases/release-rc/</link><pubDate>Mon, 07 Dec 2026 17:00:00 GMT</pubDate></item>
                    <item><title>iOS 27.2 (24B100)</title><link>https://developer.apple.com/news/releases/release-ios/</link><pubDate>Mon, 30 Nov 2026 17:00:00 GMT</pubDate></item>
                    <item><title>iPadOS 26.7.4 (23H226)</title><link>https://developer.apple.com/news/releases/release-ipados/</link><pubDate>Mon, 07 Dec 2026 17:00:00 GMT</pubDate></item>
                </channel></rss>`);
            }
            if (url.hostname === 'api.frankfurter.dev') {
                return Response.json({ rate: 26000, date: '2026-12-14' });
            }
            if (url.hostname === 'www.wikidata.org') {
                return Response.json({
                    search: [
                        { id: 'Q21697406', label: 'Your Name', description: '2016 anime film' },
                        { id: 'Q27016930', label: 'Your Name', description: '2016 novel' },
                    ],
                });
            }
            const method = url.pathname.split('/').at(-1)!;
            const body = init?.body instanceof FormData ? init.body : JSON.parse(String(init?.body ?? '{}'));
            calls.push({ method, body });
            if (method === 'getMe') {
                return Response.json({ ok: true, result: { username: 'kit_bot' } });
            }
            return Response.json({ ok: true, result: { message_id: 1 } });
        }),
    );
    const user = (id: number): Telegram.User => ({ id, first_name: id === OWNER ? 'Linh' : 'Minh', is_bot: false });
    const privateChat = (id: number): Telegram.Chat => ({ id, type: 'private', first_name: user(id).first_name });
    let nextId = 0;
    return {
        db,
        user,
        calls,
        last: () => calls.at(-1),
        async send(text: string, actor = VISITOR, extra: Partial<Telegram.Message> = {}) {
            const message_id = ++nextId;
            await ENV.loadConfig(true);
            return handleUpdate(TOKEN, {
                update_id: message_id,
                message: { message_id, text, from: user(actor), chat: privateChat(actor), date: 1700000000, ...extra },
            });
        },
        async tap(data: string) {
            await ENV.loadConfig(true);
            return handleUpdate(TOKEN, {
                update_id: ++nextId,
                callback_query: {
                    id: String(nextId),
                    from: user(VISITOR),
                    chat_instance: 'kit-test',
                    data,
                    message: { date: 1700000000, message_id: 8, chat: privateChat(VISITOR) },
                },
            });
        },
    };
}

afterEach(() => vi.unstubAllGlobals());

it('provides Vietnamese App Store lookup, compares iOS versions and distinguishes the Apple release tracks', async () => {
    const bot = fixture();
    await bot.send('/ios');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('Góc iPhone') });
    await bot.tap('toolkit:ios_widget_apps');
    expect(bot.last()?.body).toMatchObject({
        text: expect.stringContaining('iOS 15.0 trở lên'),
        reply_markup: {
            inline_keyboard: expect.arrayContaining([
                [{ text: 'Widgetsmith', url: 'https://apps.apple.com/vn/app/id1523682319' }],
            ]),
        },
    });
    await bot.send('/checkapp https://apps.apple.com/vn/app/widgetsmith/id1523682319 14.8.1');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('iOS 14.8.1 thấp hơn yêu cầu 15.0') });
    await bot.send('/checkapp 1523682319 15');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('iOS 15 đáp ứng phiên bản tối thiểu') });
    await bot.send('/iosmoi');
    expect(bot.last()?.body).toMatchObject({
        text: expect.stringMatching(/Bản phát hành[\s\S]*27\.2[\s\S]*Bản thử nghiệm hoặc RC[\s\S]*27\.3 RC/),
    });
});

it('classifies exact iOS domains and removes tracking fields without opening the link', async () => {
    const bot = fixture();
    await bot.send('/linkios https://testflight.apple.com/join/abc12345?utm_source=group&keep=a%20b');
    expect(bot.last()?.body).toMatchObject({
        text: expect.stringContaining('https://testflight.apple.com/join/abc12345?keep=a%20b'),
        link_preview_options: { is_disabled: true },
    });
    expect((bot.last()?.body as { text: string }).text).toContain('Lời mời vào bản beta TestFlight');
    await bot.send('/linkios https://apps.apple.com.example.org/vn/app/id1523682319');
    expect(bot.last()?.body).toMatchObject({
        text: expect.stringContaining('Trang web\nTên miền · apps.apple.com.example.org'),
    });
    expect(bot.calls.map(call => call.method)).toEqual(['sendMessage', 'sendMessage']);
});

it('navigates menu buttons and runs real command routes with no owner access required', async () => {
    const bot = fixture();
    await bot.send('/start menu');
    expect(bot.last()?.body).toMatchObject({
        text: '🧩 Hôm nay bạn muốn mình giúp gì?',
        reply_markup: {
            inline_keyboard: expect.arrayContaining([
                [expect.objectContaining({ callback_data: 'toolkit:tools' }), expect.anything()],
            ]),
        },
    });
    await bot.tap('toolkit:tools');
    expect(bot.last()).toMatchObject({
        method: 'editMessageText',
        body: { message_id: 8, text: expect.stringContaining('đổi thử 10 USD') },
    });
    await bot.tap('toolkit:id');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining(`ID của bạn: ${VISITOR}`) });
    await bot.tap('toolkit:dice');
    expect(bot.last()).toMatchObject({ method: 'sendDice', body: { emoji: '🎲' } });
    await bot.send('/tien 2 USD VND');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('52.000 VND') });
    await bot.send('/timphim Your Name');
    expect(bot.last()?.body).toMatchObject({
        reply_markup: {
            inline_keyboard: [[{ text: 'Your Name (2016)', url: 'https://www.wikidata.org/wiki/Q21697406' }]],
        },
    });
    await bot.send('/viettay <Bình yên>');
    const outgoing = bot.last();
    expect(outgoing?.method).toBe('sendDocument');
    const document = (outgoing!.body as FormData).get('document') as File;
    expect(await document.text()).toContain('&lt;Bình yên&gt;');
    await bot.send('/donate');
    expect(bot.last()?.body).toMatchObject({
        reply_markup: { inline_keyboard: [[{ text: 'PayPal', url: 'https://paypal.me/example' }]] },
    });
    await bot.send('/dangkenh @kenh_demo thử đăng');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('Chủ bot') });
    expect(bot.calls.some(call => call.method === 'getChat')).toBe(false);
});

it('supplies useful content for new chats and lets users try examples from the menus', async () => {
    const bot = fixture();
    for (const [action, sample] of [
        ['photos', 'Hội An'],
        ['films', 'Kiki’s Delivery Service'],
        ['media_examples', '/ocr'],
        ['afk_example', '20h'],
        ['rules_example', 'phiên bản và nguồn'],
        ['welcome_example', '{ten}'],
        ['prompts', 'Giải thích DNS'],
        ['about_guide', '/new'],
    ]) {
        await bot.tap(`toolkit:${action}`);
        expect(bot.last()).toMatchObject({
            method: 'editMessageText',
            body: { text: expect.stringContaining(sample) },
        });
    }
    await bot.tap('toolkit:quiz_0');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('12 viên kẹo') });
    await bot.tap('toolkit:quiz_0_1');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('Đúng rồi.') });
    await bot.tap('toolkit:rate_usd');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('260.000 VND') });

    await bot.send('/ghichu');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('Mẫu ghi chú để bắt đầu') });
    expect([...bot.db.keys()].some(key => key.startsWith('toolkit:note:'))).toBe(false);
    bot.db.set(GLOBAL_CONFIG_KEY, JSON.stringify({ settings: { allowAllUsers: true } }));
    await bot.send('/donate');
    expect(bot.last()?.body).toMatchObject({
        reply_markup: {
            inline_keyboard: expect.arrayContaining([
                [{ text: '💌 Chia sẻ bot với bạn bè', url: expect.stringContaining('https://t.me/share/url?') }],
            ]),
        },
    });
});

it('keeps notes private to their chat and clears group AFK after the user returns', async () => {
    const bot = fixture();
    await bot.send('/luughi lich | Họp lúc 20h', OWNER);
    await bot.send('/ghichu lich', VISITOR);
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('chưa tìm thấy') });
    await bot.send('/ghichu lich', OWNER);
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('Họp lúc 20h') });

    await bot.send('/afk đang học', OWNER, { chat: GROUP });
    const target = {
        chat: GROUP,
        from: bot.user(OWNER),
        text: 'Mình đi đây',
        message_id: 22,
        date: 1700000000,
    } satisfies Telegram.Message;
    await bot.send('Bạn ơi', VISITOR, { chat: GROUP, reply_to_message: target });
    expect(
        bot.calls.some(call => call.method === 'sendMessage' && JSON.stringify(call.body).includes('đang học')),
    ).toBe(true);
    await bot.send('Mình về rồi', OWNER, { chat: GROUP });
    expect(
        bot.calls.some(call => call.method === 'sendMessage' && JSON.stringify(call.body).includes('tắt báo bận')),
    ).toBe(true);
    expect([...bot.db.keys()].some(key => key.startsWith('toolkit:afk:'))).toBe(false);
});
