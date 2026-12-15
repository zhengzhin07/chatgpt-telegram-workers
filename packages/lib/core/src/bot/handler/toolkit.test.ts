import type * as Telegram from 'telegram-bot-api-types';
import { ENV, GLOBAL_CONFIG_KEY } from '@chatgpt-telegram-workers/config';
import { afterEach, expect, it, vi } from 'vitest';
import { handleUpdate } from './index';

const TOKEN = '123:TOOLKIT';
const OWNER = 501;
const VISITOR = 502;
const GROUP: Telegram.Chat = { id: -100555, type: 'supergroup', title: 'Tiện ích' };

function fixture() {
    const db = new Map<string, string>([[GLOBAL_CONFIG_KEY, JSON.stringify({ settings: { allowAllUsers: true } })]]);
    ENV.merge({
        ADMIN_ID: OWNER,
        TELEGRAM_TOKEN: TOKEN,
        DATABASE: {
            get: async (key: string) => db.get(key) ?? null,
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
        async tap(data: string, extra: Partial<Telegram.Message> = {}) {
            await ENV.loadConfig(true);
            return handleUpdate(TOKEN, {
                update_id: ++nextId,
                callback_query: {
                    id: String(nextId),
                    from: user(VISITOR),
                    chat_instance: 'kit-test',
                    data,
                    message: { date: 1700000000, message_id: 8, chat: privateChat(VISITOR), ...extra },
                },
            });
        },
    };
}

afterEach(() => vi.unstubAllGlobals());

it('keeps a focused command panel and updates buttons left over from the old menu', async () => {
    const bot = fixture();
    await bot.send('/start menu');
    expect(bot.last()?.body).toMatchObject({
        text: expect.stringContaining('Anh cần em giúp gì nè?'),
        reply_markup: {
            inline_keyboard: expect.arrayContaining([
                [{ text: 'Lấy File IPA', callback_data: 'ipa:open' }],
                [{ text: '🪪 Xem ID Telegram', callback_data: 'toolkit:getid' }],
            ]),
        },
    });
    await bot.tap('toolkit:games');
    expect(bot.last()).toMatchObject({
        method: 'editMessageText',
        body: { text: expect.stringContaining('mở kho hoặc tìm file') },
    });
    await bot.send('/xucxac');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('/help') });
    expect(bot.calls.some(call => call.method === 'sendDice')).toBe(false);
    expect([...bot.db.keys()].some(key => key.startsWith('history:'))).toBe(false);
});

it('answers group help and ID commands without calling AI for ordinary group messages', async () => {
    const bot = fixture();
    await bot.send('Xin chào @kit_bot', VISITOR, {
        chat: GROUP,
        entities: [{ type: 'mention', offset: 9, length: 8 }],
    });
    expect(bot.calls).toHaveLength(0);
    await bot.send('/help', VISITOR, { chat: GROUP });
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('nhận ngay trong nhóm') });
    await bot.send('/getid', VISITOR, { chat: GROUP });
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('ID cuộc chat: -100555') });
});

it('shows privacy only in private chats and removes the button from old group menus when tapped', async () => {
    const bot = fixture();
    const privacy = { text: '🔒 Quyền riêng tư', callback_data: 'toolkit:privacy' };
    const id = { text: '🪪 Xem ID Telegram', callback_data: 'toolkit:getid' };
    await bot.send('/help', VISITOR, { chat: GROUP });
    const { reply_markup } = bot.last()?.body as { reply_markup: Telegram.InlineKeyboardMarkup };
    expect(reply_markup.inline_keyboard.flat()).not.toContainEqual(privacy);
    expect(reply_markup.inline_keyboard.flat()).toContainEqual(id);
    bot.calls.length = 0;
    await bot.send('/privacy', VISITOR, { chat: GROUP });
    expect(bot.calls).toHaveLength(0);
    await bot.tap(privacy.callback_data, {
        chat: GROUP,
        reply_markup: { inline_keyboard: [[privacy], [id]] },
    });
    expect(bot.calls.map(call => call.method)).toEqual(['answerCallbackQuery', 'editMessageReplyMarkup']);
    expect(bot.last()?.body).toEqual({
        chat_id: GROUP.id,
        message_id: 8,
        reply_markup: { inline_keyboard: [[id]] },
    });
    await bot.send('/start menu');
    expect(bot.last()?.body).toMatchObject({
        reply_markup: { inline_keyboard: expect.arrayContaining([[privacy]]) },
    });
    await bot.tap(privacy.callback_data);
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('Dữ liệu khi dùng bot') });
    await bot.send('/privacy');
    expect(bot.last()?.body).toMatchObject({ text: expect.stringContaining('Dữ liệu khi dùng bot') });
});
