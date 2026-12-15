import type { KVNamespaceBinding } from '@chatgpt-telegram-workers/config';
import type * as Telegram from 'telegram-bot-api-types';
import { ENV, GLOBAL_CONFIG_KEY } from '@chatgpt-telegram-workers/config';
import { afterEach, expect, it, vi } from 'vitest';
import { commandsBindScope } from '../command';
import type { WaitUntil } from '../context';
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
    const calls: { method: string; params: Telegram.SendMessageParams & { document?: string; message_id?: number } }[] =
        [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, request: RequestInit) => {
            const method = url.split('/').at(-1) || '';
            calls.push({ method, params: request.body ? JSON.parse(String(request.body)) : {} });
            if (method === 'getMe') {
                return Response.json({ ok: true, result: { username: 'ipa_test_bot' } });
            }
            return Response.json({ ok: true, result: { message_id: 1000 + calls.length } });
        }),
    );
    let nextId = 1;
    const chat = (id: number): Telegram.Chat => ({ id, type: 'private', first_name: 'Người dùng' });
    const user = (id: number): Telegram.User => ({ id, is_bot: false, first_name: 'Người dùng' });
    return {
        entries,
        calls,
        last: () => calls.at(-1),
        async send(from: number, payload: Partial<Telegram.Message>, waitUntil?: WaitUntil) {
            const message_id = nextId++;
            await ENV.loadConfig(true);
            return handleUpdate(
                TOKEN,
                {
                    update_id: message_id,
                    message: { message_id, date: 1700000000, chat: chat(from), from: user(from), ...payload },
                },
                waitUntil,
            );
        },
        async tap(data: string, from = VISITOR, destination = chat(from), thread?: number, waitUntil?: WaitUntil) {
            const update_id = nextId++;
            return handleUpdate(
                TOKEN,
                {
                    update_id,
                    callback_query: {
                        id: String(update_id),
                        from: user(from),
                        chat_instance: 'private-test',
                        data,
                        message: { message_id: 5, date: 1700000000, chat: destination, message_thread_id: thread },
                    },
                },
                waitUntil,
            );
        },
    };
}

function file(index: number): Telegram.Document {
    return { file_id: `file-${index}`, file_unique_id: `unique-${index}`, file_name: `App ${index}.ipa` };
}

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('deletes group IPA lists after thirty seconds and documents after fifteen seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const bot = setup(true);
    const tasks: Promise<unknown>[] = [];
    const waitUntil: WaitUntil = task => void tasks.push(task);
    const group: Telegram.Chat = { id: -100441, type: 'supergroup', title: 'Nhóm dùng thử' };
    await bot.send(ADMIN, { document: file(1) }, waitUntil);
    expect(tasks).toHaveLength(0);
    const listing = await bot.send(VISITOR, { chat: group, text: '/ipa' }, waitUntil);
    const listId = ((await listing!.json()) as Telegram.ResponseWithMessage).result.message_id;
    const tappedListing = await bot.tap('ipa:open', VISITOR, group, 12, waitUntil);
    const tappedListId = ((await tappedListing!.json()) as Telegram.ResponseWithMessage).result.message_id;
    const button = (bot.last()!.params.reply_markup as Telegram.InlineKeyboardMarkup).inline_keyboard[0][0];
    if (!('callback_data' in button) || !button.callback_data) {
        throw new Error('Expected a file callback');
    }
    const receipt = await bot.tap(button.callback_data, VISITOR, group, 12, waitUntil);
    const fileId = ((await receipt!.json()) as Telegram.ResponseWithMessage).result.message_id;
    expect(tasks).toHaveLength(3);
    const deletions = () => bot.calls.filter(call => call.method === 'deleteMessage').map(call => call.params);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(deletions()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(deletions()).toEqual([{ chat_id: group.id, message_id: fileId }]);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(deletions()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(tasks);
    expect(deletions()).toEqual([
        { chat_id: group.id, message_id: fileId },
        { chat_id: group.id, message_id: listId },
        { chat_id: group.id, message_id: tappedListId },
    ]);
});

it('shows the Start button publicly and lists and sends IPA files uploaded by the administrator', async () => {
    const bot = setup();
    const libraryKeys = () => [...bot.entries.keys()].filter(key => key.startsWith('ipa:library:'));
    for (const user of [ADMIN, VISITOR]) {
        await bot.send(user, { text: '/start' });
        expect(bot.last()?.params.text).toBe('Em là vợ zhengzhin, anh cần em giúp gì nè? 🥰');
        expect(bot.last()?.params.reply_markup).toEqual({
            inline_keyboard: [
                [{ text: 'Lấy File IPA', callback_data: 'ipa:open' }],
                [{ text: '🔎 Tìm File IPA', callback_data: 'ipa:search' }],
                ...(user === ADMIN
                    ? [
                          [{ text: '🗑 Gỡ file IPA', callback_data: 'ipa:manage' }],
                          [{ text: '🛡 Quản trị nhóm', callback_data: 'gp:home' }],
                      ]
                    : []),
                [{ text: '🌸 Em giúp gì được nè?', callback_data: 'toolkit:home' }],
            ],
        });
    }
    await bot.tap('ipa:open');
    expect(bot.last()?.params.text).toContain('Chưa có file IPA');
    expect(bot.last()?.params.reply_markup).toMatchObject({ inline_keyboard: [] });
    await bot.send(VISITOR, { document: file(99) });
    expect(libraryKeys()).toHaveLength(0);
    expect(bot.last()?.params.text).toContain('chủ bot cất file');
    await bot.send(ADMIN, { document: file(1) });
    await bot.send(ADMIN, { document: file(1) });
    expect(libraryKeys()).toHaveLength(1);
    expect(bot.last()?.params.text).toContain('Em cất App 1.ipa');
    await bot.tap('ipa:open');
    const markup = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(markup.inline_keyboard.flat().map(button => button.text)).toEqual(['App 1.ipa']);
    await bot.send(VISITOR, { text: '/ipa' });
    expect(bot.last()?.params.reply_markup).toEqual(markup);
    const button = markup.inline_keyboard[0][0];
    await bot.tap('callback_data' in button ? button.callback_data || '' : '');
    expect(bot.last()).toMatchObject({
        method: 'sendDocument',
        params: {
            chat_id: VISITOR,
            document: 'file-1',
            caption: expect.stringContaining('File của anh đây. Em mang tới tận chat rồi, yo~'),
        },
    });
});

it('requires the owner’s confirmation, protects a re-upload, and stops delivery through old links after removal', async () => {
    const bot = setup();
    const group: Telegram.Chat = { id: -100441, type: 'supergroup', title: 'Nhóm dùng thử' };
    const button = (label: string) => {
        const markup = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
        const match = markup.inline_keyboard.flat().find(item => item.text.includes(label));
        if (!match || !('callback_data' in match) || !match.callback_data) throw Error(`Missing button ${label}`);
        expect(new TextEncoder().encode(match.callback_data).length).toBeLessThanOrEqual(64);
        return match.callback_data;
    };
    await bot.send(ADMIN, { document: file(1) });
    await bot.send(ADMIN, { document: file(2) });
    await bot.tap('ipa:open');
    const oldDownload = button('App 1.ipa');
    const key = `ipa:library:${oldDownload.split(':')[2]}`;
    // Entries created before this feature have no upload revision.
    bot.entries.set(key, {
        value: JSON.stringify({ name: 'App 1.ipa', fileId: 'file-1' }),
        metadata: { name: 'App 1.ipa' },
    });
    await bot.tap('ipa:manage', ADMIN);
    const select = button('App 1.ipa');
    await bot.tap(select, ADMIN);
    expect(bot.last()?.params.text).toContain('Chốt giúp em');
    const confirmation = button('Xác nhận gỡ');
    const cancel = button('Giữ file');
    expect(bot.entries.has(key)).toBe(true);
    await bot.tap(confirmation, VISITOR);
    expect(bot.last()?.method).toBe('answerCallbackQuery');
    await bot.tap(confirmation, ADMIN, group);
    expect(bot.last()?.method).toBe('answerCallbackQuery');
    expect(bot.entries.has(key)).toBe(true);
    await bot.tap(cancel, ADMIN);
    expect(bot.last()?.params.text).toContain('Anh chọn file');
    expect(bot.entries.has(key)).toBe(true);
    await bot.send(ADMIN, { document: file(1) });
    await bot.tap(confirmation, ADMIN);
    expect(bot.last()?.params.text).toContain('vừa được cập nhật');
    expect(bot.entries.has(key)).toBe(true);
    await bot.tap(select, ADMIN);
    await bot.tap(button('Xác nhận gỡ'), ADMIN);
    expect(bot.last()?.params.text).toContain('Em gỡ “App 1.ipa” khỏi kho IPA');
    expect(bot.entries.has(key)).toBe(false);
    expect(button('App 2.ipa')).toContain('ipa:rm:');
    await bot.tap(oldDownload);
    expect(bot.last()?.params.text).toContain('rời kệ');
    await bot.send(VISITOR, { text: '/timipa App 1' });
    expect(bot.last()?.params.text).toContain('chưa thấy');
});

it('opens and sends an IPA in the same group topic without a private chat', async () => {
    const bot = setup(true);
    await bot.send(ADMIN, { document: file(1) });
    const group: Telegram.Chat = { id: -100441, type: 'supergroup', title: 'Nhóm dùng thử' };
    await bot.send(VISITOR, { chat: group, text: '/start', message_thread_id: 12 });
    expect(bot.last()?.params.reply_markup).toEqual({
        inline_keyboard: [[{ text: 'Lấy File IPA', callback_data: 'ipa:open' }]],
    });
    await bot.tap('ipa:open', VISITOR, group, 12);
    expect(bot.last()).toMatchObject({ method: 'sendMessage', params: { chat_id: group.id, message_thread_id: 12 } });
    const fileButton = (bot.last()!.params.reply_markup as Telegram.InlineKeyboardMarkup).inline_keyboard[0][0];
    expect(fileButton).toMatchObject({ text: 'App 1.ipa', callback_data: expect.stringMatching(/^ipa:file:/) });
    await bot.tap('callback_data' in fileButton ? fileButton.callback_data || '' : '', VISITOR + 1, group, 12);
    expect(bot.last()).toMatchObject({
        method: 'sendDocument',
        params: { chat_id: group.id, message_thread_id: 12, document: 'file-1' },
    });
    await bot.send(VISITOR, { chat: group, text: '/ipa@ipa_test_bot', message_thread_id: 12 });
    expect(bot.last()?.params.text).toContain('Kho IPA của em');
    await bot.send(VISITOR, { chat: group, text: '/ipa@another_bot' });
    expect(bot.last()?.method).toBe('getMe');
    await bot.send(VISITOR, { text: '/start ipa' });
    expect(bot.last()?.params.text).toContain('Kho IPA của em');
    expect(commandsBindScope().all_group_chats.commands).toContainEqual({
        command: 'ipa',
        description: 'Mở kho IPA ngay trong nhóm',
    });
});

it('finds stored IPA files by normalized name and sends group results to the group', async () => {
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

    const group = { type: 'supergroup', title: 'Nhóm', id: -100441 } satisfies Telegram.Chat;
    await bot.send(VISITOR, { chat: group, text: '/timipa@ipa_test_bot so tay 2.0' });
    const groupResult = (bot.last()!.params.reply_markup as Telegram.InlineKeyboardMarkup).inline_keyboard[0][0];
    expect(groupResult).toMatchObject({
        text: 'Sổ tay 2.0.ipa',
        callback_data: expect.stringMatching(/^ipa:file:/),
    });
    expect(bot.last()?.method).toBe('sendMessage');
    if (!('callback_data' in groupResult) || !groupResult.callback_data) {
        throw new Error('Expected a file callback');
    }
    await bot.tap(groupResult.callback_data, VISITOR, group);
    expect(bot.last()).toMatchObject({ method: 'sendDocument', params: { chat_id: group.id, document: 'file-2' } });
    await bot.send(VISITOR, { text: `/start ipa_file_${groupResult.callback_data.slice('ipa:file:'.length)}` });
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
    expect(menus.all_private_chats.commands.map(item => item.command)).not.toContain('appvn');
    const moderatorCommands = menus.all_chat_administrators.commands.map(item => item.command);
    expect(menus.owner.commands.map(item => item.command)).toEqual(
        expect.arrayContaining([...moderatorCommands, 'ketnoinhom']),
    );
    expect(menus.all_private_chats.commands.map(item => item.command)).not.toContain('tukhoa');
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
            'kiemtra',
            'settag',
            'video',
            'xoa',
            'kick',
        ]),
    );
});

it('does not deliver an IPA callback in a group excluded from the library', async () => {
    const bot = setup(false);
    await bot.send(ADMIN, { document: file(1) });
    await bot.tap('ipa:open');
    const markup = bot.last()!.params.reply_markup as Telegram.InlineKeyboardMarkup;
    const fileButton = markup.inline_keyboard[0][0];
    const group: Telegram.Chat = { id: -100441, type: 'supergroup', title: 'Nhóm chưa được phép' };
    await bot.tap('callback_data' in fileButton ? fileButton.callback_data || '' : '', VISITOR, group);
    expect(bot.last()?.method).not.toBe('sendDocument');
});

it('keeps owner help focused on IPA, data and administration', async () => {
    const bot = setup();
    await bot.send(ADMIN, { text: '/help' });
    const help = bot.last()?.params.text || '';
    for (const label of [
        'mở kho hoặc tìm file',
        'gửi hoặc chuyển tiếp tệp .ipa',
        'settings.startMessage',
        'settings.systemInitMessage',
        '/quanlynhom',
        '/ketnoinhom',
    ]) {
        expect(help).toContain(label);
    }
    expect(help).not.toMatch(/\/(?:sanpham|themsp|ansp|dat)(?=\s|$)/);
    await bot.send(ADMIN, { text: '/setenv settings.startMessage=Chào mừng bạn!' });
    await bot.send(VISITOR, { text: '/start demo' });
    expect(bot.last()?.params.text).toBe('Chào mừng bạn!');
    await bot.send(ADMIN, { text: '/new' });
    expect(bot.last()?.params.text).toContain('Em mở cuộc trò chuyện mới');
});

it('paginates files from multiple KV pages and keeps them available to a private visitor', async () => {
    const bot = setup();
    for (let index = 1; index <= 11; index += 1) {
        await bot.send(ADMIN, { document: file(index) });
    }
    await bot.tap('ipa:open');
    expect(bot.last()?.params.text).toContain('Trang 1/2');
    expect(bot.last()?.params.text).toContain('Anh chạm tên file là em gửi ngay ở đây, yo~');
    expect(bot.last()?.params.text).toContain('/timipa');
    const first = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(first.inline_keyboard.at(-1)).toEqual([{ text: 'Trang sau ›', callback_data: 'ipa:page:1' }]);
    await bot.tap('ipa:page:1');
    expect(bot.last()?.method).toBe('editMessageText');
    expect(bot.last()?.params.text).toContain('Trang 2/2');
    const last = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(last.inline_keyboard.flat().map(button => button.text)).toEqual(['App 11.ipa', '‹ Trang trước']);
    await bot.tap('ipa:manage', ADMIN);
    await bot.tap('ipa:manage:1', ADMIN);
    const removal = bot.last()?.params.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(removal.inline_keyboard.flat().map(button => button.text)).toEqual(['App 11.ipa', '‹ Trang trước']);
});
