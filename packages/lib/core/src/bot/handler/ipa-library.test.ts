import type { KVNamespaceBinding } from '@chatgpt-telegram-workers/config';
import type * as Telegram from 'telegram-bot-api-types';
import { ENV, GLOBAL_CONFIG_KEY } from '@chatgpt-telegram-workers/config';
import { afterEach, expect, it, vi } from 'vitest';
import { commandsBindScope } from '../command';
import { handleUpdate } from './index';

const TOKEN = '123:TEST';
const ADMIN = 1001;
const VISITOR = 1002;

function setup(allowAllUsers = false) {
    const entries = new Map<string, { value: string; metadata?: unknown }>();
    entries.set(GLOBAL_CONFIG_KEY, { value: JSON.stringify({ settings: { allowAllUsers } }) });
    const database: KVNamespaceBinding = {
        async get(key) {
            return entries.get(key)?.value ?? null;
        },
        async put(key, value, options) {
            entries.set(key, { value, metadata: options?.metadata });
        },
        async delete(key) {
            entries.delete(key);
        },
        async list({ prefix, cursor }) {
            const start = Number(cursor || 0);
            const keys = [...entries].filter(([key]) => key.startsWith(prefix));
            // Small pages exercise the Workers KV cursor without a large catalogue.
            const page = keys.slice(start, start + 3).map(([name, entry]) => ({ name, metadata: entry.metadata }));
            return start + page.length === keys.length
                ? { keys: page, list_complete: true }
                : { keys: page, list_complete: false, cursor: String(start + page.length) };
        },
    };
    ENV.merge({ TELEGRAM_TOKEN: TOKEN, ADMIN_ID: ADMIN, DATABASE: database });
    const calls: { method: string; params: Telegram.SendMessageParams & { document?: string } }[] = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, request: RequestInit) => {
            const method = url.split('/').at(-1) || '';
            calls.push({ method, params: request.body ? JSON.parse(String(request.body)) : {} });
            if (method === 'getMe') {
                return Response.json({ ok: true, result: { username: 'ipa_test_bot' } });
            }
            return Response.json({ ok: true, result: { message_id: 1 } });
        }),
    );
    let nextId = 1;
    const chat = (id: number): Telegram.Chat => ({ id, type: 'private', first_name: 'Người dùng' });
    const user = (id: number): Telegram.User => ({ id, is_bot: false, first_name: 'Người dùng' });
    return {
        entries,
        last: () => calls.at(-1),
        async send(from: number, payload: Partial<Telegram.Message>) {
            const message_id = nextId++;
            await ENV.loadConfig(true);
            return handleUpdate(TOKEN, {
                update_id: message_id,
                message: { message_id, date: 1700000000, chat: chat(from), from: user(from), ...payload },
            });
        },
        async tap(data: string, from = VISITOR) {
            const update_id = nextId++;
            return handleUpdate(TOKEN, {
                update_id,
                callback_query: {
                    id: String(update_id),
                    from: user(from),
                    chat_instance: 'private-test',
                    data,
                    message: { message_id: 5, date: 1700000000, chat: chat(from) },
                },
            });
        },
    };
}

function file(index: number): Telegram.Document {
    return { file_id: `file-${index}`, file_unique_id: `unique-${index}`, file_name: `App ${index}.ipa` };
}

afterEach(() => vi.unstubAllGlobals());

it('shows the Start button publicly and lists and sends IPA files uploaded by the administrator', async () => {
    const bot = setup();
    const libraryKeys = () => [...bot.entries.keys()].filter(key => key.startsWith('ipa:library:'));
    for (const user of [ADMIN, VISITOR]) {
        await bot.send(user, { text: '/start' });
        expect(bot.last()?.params.text).toBe('Mình là vợ zhengzhin, mình có thể giúp gì cho bạn 🥰');
        expect(bot.last()?.params.reply_markup).toMatchObject({
            inline_keyboard: [
                [{ text: 'Lấy File IPA', callback_data: 'ipa:open' }],
                [{ text: '🧩 Tiện ích của mình', callback_data: 'toolkit:home' }],
            ],
        });
    }
    await bot.tap('ipa:open');
    expect(bot.last()?.params.text).toContain('Chưa có file IPA');
    expect(bot.last()?.params.reply_markup).toMatchObject({
        inline_keyboard: expect.arrayContaining([
            [{ text: '🧪 TestFlight của Apple', url: 'https://testflight.apple.com/' }],
        ]),
    });
    await bot.send(VISITOR, { document: file(99) });
    expect(libraryKeys()).toHaveLength(0);
    expect(bot.last()?.params.text).toContain('Tài khoản quản trị');
    await bot.send(ADMIN, { document: file(1) });
    await bot.send(ADMIN, { document: file(1) });
    expect(libraryKeys()).toHaveLength(1);
    expect(bot.last()?.params.text).toContain('Đã thêm App 1.ipa');
    await bot.tap('ipa:open');
    const markup = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(markup.inline_keyboard.flat().map(button => button.text)).toEqual([
        'App 1.ipa',
        '🍏 Nguồn app iOS chính thức',
    ]);
    await bot.send(VISITOR, { text: '/ipa' });
    expect(bot.last()?.params.reply_markup).toEqual(markup);
    const button = markup.inline_keyboard[0][0];
    await bot.tap('callback_data' in button ? button.callback_data || '' : '');
    expect(bot.last()).toMatchObject({ method: 'sendDocument', params: { chat_id: VISITOR, document: 'file-1' } });
});

it('opens the private IPA catalogue from group commands when the bot is public', async () => {
    const bot = setup(true);
    await bot.send(ADMIN, { document: file(1) });
    const group: Telegram.Chat = { id: -100441, type: 'supergroup', title: 'Nhóm dùng thử' };
    for (const text of ['/start', '/ipa@ipa_test_bot']) {
        await bot.send(VISITOR, { chat: group, text });
        const markup = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
        expect(markup.inline_keyboard[0]).toEqual([
            { text: 'Lấy File IPA', url: 'https://t.me/ipa_test_bot?start=ipa' },
        ]);
        if (text === '/start') {
            expect(markup.inline_keyboard[1]).toEqual([
                { text: '🧩 Tiện ích của mình', url: 'https://t.me/ipa_test_bot?start=menu' },
            ]);
        }
    }
    const before = bot.last();
    await bot.send(VISITOR, { chat: group, text: '/ipa@another_bot' });
    expect(bot.last()?.method).toBe('getMe');
    expect(before?.method).toBe('sendMessage');
    await bot.send(VISITOR, { text: '/start ipa' });
    expect(bot.last()?.params.text).toContain('Danh sách file IPA');
    expect(commandsBindScope().all_group_chats.commands).toContainEqual({
        command: 'ipa',
        description: 'Mở kho IPA trong chat riêng',
    });
});

it('finds stored IPA files by normalized name and delivers group results privately', async () => {
    const bot = setup(true);
    await bot.send(ADMIN, { document: { ...file(1), file_name: 'Sổ tay 3.0.ipa' } });
    await bot.send(ADMIN, { document: { ...file(2), file_name: 'Sổ tay 2.0.ipa' } });
    await bot.send(VISITOR, { text: '/timipa SO TAY 3.0' });
    const privateResults = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(privateResults.inline_keyboard[0][0]).toMatchObject({
        text: 'Sổ tay 3.0.ipa',
        callback_data: expect.stringMatching(/^ipa:file:/),
    });
    expect(JSON.stringify(privateResults)).not.toContain('Sổ tay 2.0.ipa');

    await bot.send(VISITOR, {
        chat: { type: 'supergroup', title: 'Nhóm', id: -100441 },
        text: '/timipa@ipa_test_bot so tay 2.0',
    });
    const groupResult = (bot.last()!.params.reply_markup as Telegram.InlineKeyboardMarkup).inline_keyboard[0][0];
    expect(groupResult).toMatchObject({
        text: 'Sổ tay 2.0.ipa',
        url: expect.stringContaining('https://t.me/ipa_test_bot?start=ipa_file_'),
    });
    expect(bot.last()?.method).toBe('sendMessage');
    if (!('url' in groupResult) || !groupResult.url) {
        throw new Error('Expected a Telegram deep link');
    }
    await bot.send(VISITOR, { text: `/start ${new URL(groupResult.url).searchParams.get('start')}` });
    expect(bot.last()).toMatchObject({ method: 'sendDocument', params: { chat_id: VISITOR, document: 'file-2' } });
});

it('publishes IPA and moderation commands in the Telegram menus where they can be used', async () => {
    const bot = setup();
    await bot.send(ADMIN, { text: '/start' });
    const menus = commandsBindScope();
    expect(menus.all_private_chats.commands).toContainEqual({ command: 'ipa', description: 'Mở danh sách file IPA' });
    expect(menus.all_private_chats.commands.map(item => item.command)).not.toContain('setenv');
    expect(menus.owner).toMatchObject({
        scope: { type: 'chat', chat_id: ADMIN },
        commands: expect.arrayContaining([
            expect.objectContaining({ command: 'ipa' }),
            expect.objectContaining({ command: 'setenv' }),
        ]),
    });
    expect(menus.all_group_chats.commands).toContainEqual({ command: 'noiquy', description: 'Xem nội quy nhóm' });
    expect(menus.all_group_chats.commands.map(item => item.command)).not.toContain('ban');
    const moderatorCommands = menus.all_chat_administrators.commands.map(item => item.command);
    expect(moderatorCommands).toEqual(
        expect.arrayContaining([
            'noiquy',
            'quanlynhom',
            'datnoiquy',
            'datchao',
            'tukhoa',
            'xoatukhoa',
            'canhcao',
            'mute',
            'unmute',
            'ban',
            'unban',
        ]),
    );
});

it('lists the current IPA, welcome and group features in the owner help without sales commands', async () => {
    const bot = setup();
    await bot.send(ADMIN, { text: '/help' });
    const help = bot.last()?.params.text || '';
    for (const label of [
        'Lấy File IPA',
        'gửi hoặc chuyển tiếp tệp .ipa',
        'settings.startMessage',
        'settings.systemInitMessage',
        '/quanlynhom bat',
        '/quanlynhom tat',
        '/noiquy',
        '/datnoiquy',
        '/datchao',
        '/tukhoa',
        '/xoatukhoa',
        '/canhcao',
        '/mute',
        '/unmute',
        '/ban',
        '/unban',
    ]) {
        expect(help).toContain(label);
    }
    expect(help).not.toMatch(/\/(?:sanpham|themsp|ansp|dat)(?=\s|$)/);
    await bot.send(ADMIN, { text: '/setenv settings.startMessage=Chào mừng bạn!' });
    await bot.send(VISITOR, { text: '/start demo' });
    expect(bot.last()?.params.text).toBe('Chào mừng bạn!');
    await bot.send(ADMIN, { text: '/new' });
    expect(bot.last()?.params.text).toBe('Đã bắt đầu cuộc trò chuyện mới.');
});

it('paginates files from multiple KV pages and keeps them available to a private visitor', async () => {
    const bot = setup();
    for (let index = 1; index <= 11; index += 1) {
        await bot.send(ADMIN, { document: file(index) });
    }
    await bot.tap('ipa:open');
    expect(bot.last()?.params.text).toContain('(1/2)');
    const first = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(first.inline_keyboard.at(-2)).toEqual([{ text: 'Trang sau ›', callback_data: 'ipa:page:1' }]);
    await bot.tap('ipa:page:1');
    expect(bot.last()?.method).toBe('editMessageText');
    expect(bot.last()?.params.text).toContain('(2/2)');
    const last = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(last.inline_keyboard.flat().map(button => button.text)).toEqual([
        'App 11.ipa',
        '‹ Trang trước',
        '🍏 Nguồn app iOS chính thức',
    ]);
});
