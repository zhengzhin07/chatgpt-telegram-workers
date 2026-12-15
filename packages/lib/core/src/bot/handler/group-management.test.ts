import type { KVNamespaceBinding } from '@chatgpt-telegram-workers/config';
import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { afterEach, expect, it, vi } from 'vitest';
import type { GroupMemberDirectory, GroupMemberProfile } from '../group-member-directory';
import { handleUpdate } from './index';
import { SHARE_DO_CHUA_ID, SHARE_DO_CHUA_RULES } from './share-do-chua-rules';

const TOKEN = '123:TEST';
const GROUP = -100123;
const ADMIN = 101;
const LIMITED_ADMIN = 102;
const MEMBER = 103;
const OTHER_ADMIN = 104;
const ownerChat = { id: ADMIN, type: 'private', first_name: 'Chủ bot' } as const;
const shareChat = { id: SHARE_DO_CHUA_ID, type: 'supergroup', title: 'Share đồ chùa' } as const;

function fixture(canDelete = true) {
    const records = new Map<string, string>([
        ['config:global', JSON.stringify({ settings: { language: 'zh-cn', systemInitMessage: null } })],
    ]);
    const metadata = new Map<string, unknown>();
    const database: KVNamespaceBinding = {
        async get(key) {
            return records.get(key) ?? null;
        },
        async put(key, value, options) {
            records.set(key, value);
            metadata.set(key, options?.metadata);
        },
        async delete(key) {
            records.delete(key);
            metadata.delete(key);
        },
        async list({ prefix }) {
            return {
                keys: [...records.keys()]
                    .filter(key => key.startsWith(prefix))
                    .map(name => ({ name, metadata: metadata.get(name) })),
                list_complete: true,
            };
        },
    };
    const calls: { method: string; payload: Record<string, unknown> }[] = [];
    const members = new Map<number, Telegram.User>();
    const indexed = new Map<number, Map<number, GroupMemberProfile>>();
    const directory: GroupMemberDirectory = {
        async remember(chatId, profiles) {
            const group = indexed.get(chatId) ?? new Map<number, GroupMemberProfile>();
            indexed.set(chatId, group);
            for (const profile of profiles) group.set(profile.id, profile);
        },
        async find(chatId, name, byUsername) {
            return [...(indexed.get(chatId)?.values() ?? [])]
                .filter(
                    member =>
                        member.username === name || (!byUsername && [member.firstName, member.fullName].includes(name)),
                )
                .map(member => member.id);
        },
    };
    const banned = new Set<number>();
    const demoted = new Set<number>();
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
            const method = url.split('/').at(-1) || '';
            const payload = (init.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
            calls.push({ method, payload });
            if (method === 'completions') {
                return Response.json({
                    choices: [{ message: { role: 'assistant', content: 'Anh muốn em giải đáp phần nào, ne~?' } }],
                });
            }
            if (method === 'getMe') {
                return Response.json({ ok: true, result: { username: 'group_test_bot' } });
            }
            if (method === 'getChat') {
                return Response.json({
                    ok: true,
                    result: { id: payload.chat_id, type: 'supergroup', title: 'Nhóm thử' },
                });
            }
            if (method === 'deleteMessage' && !canDelete) {
                return Response.json({ ok: false }, { status: 403 });
            }
            if (method === 'getChatMember') {
                const user = Number(payload.user_id);
                const admin = !demoted.has(user) && [ADMIN, LIMITED_ADMIN, OTHER_ADMIN, 123].includes(user);
                const status = admin ? 'administrator' : banned.has(user) ? 'kicked' : 'member';
                return Response.json({
                    ok: true,
                    result: {
                        status,
                        user: members.get(user),
                        can_restrict_members: user === ADMIN,
                        can_delete_messages: user === ADMIN,
                        can_manage_tags: user === ADMIN,
                        tag: user === MEMBER ? 'Thành viên cũ' : undefined,
                    },
                });
            }
            if (method === 'banChatMember') {
                banned.add(Number(payload.user_id));
            }
            if (method === 'unbanChatMember') {
                banned.delete(Number(payload.user_id));
            }
            return Response.json({ ok: true, result: true });
        }),
    );
    ENV.merge({ TELEGRAM_TOKEN: TOKEN, ADMIN_ID: ADMIN, DATABASE: database });
    const member = (id: number, name = 'Minh'): Telegram.User => ({ id, first_name: name, is_bot: false });
    const chat: Telegram.Chat = { id: GROUP, title: 'Nhóm thử', type: 'supergroup' };
    let nextId = 1;
    return {
        calls,
        members,
        records,
        demoted,
        reply: () => calls.filter(call => call.method === 'sendMessage').at(-1)?.payload.text,
        async tap(data: string, from = ADMIN, chat: Telegram.Chat = ownerChat) {
            const id = nextId++;
            await ENV.loadConfig(true);
            await handleUpdate(
                TOKEN,
                {
                    update_id: id,
                    callback_query: {
                        id: String(id),
                        from: member(from),
                        chat_instance: 'panel-test',
                        data,
                        message: { chat, message_id: 500, date: 1700000000 },
                    },
                },
                undefined,
                { groupMemberDirectory: directory },
            );
            const menu = calls.findLast(call => call.method === 'sendMessage' || call.method === 'editMessageText');
            const markup = menu?.payload.reply_markup as Telegram.InlineKeyboardMarkup | undefined;
            return markup?.inline_keyboard?.flat() ?? [];
        },
        async send(text: string, from = MEMBER, data: Partial<Telegram.Message> = {}) {
            const message_id = nextId++;
            await ENV.loadConfig(true);
            await handleUpdate(
                TOKEN,
                {
                    update_id: message_id,
                    message: {
                        message_id,
                        date: 1700000000,
                        chat,
                        from: members.get(from) ?? member(from),
                        text,
                        ...data,
                    },
                },
                undefined,
                { groupMemberDirectory: directory },
            );
        },
        target(id: number): Telegram.Message {
            return { message_id: 500, date: 1700000000, chat, from: member(id), text: 'Tin nhắn' };
        },
        member,
    };
}

afterEach(() => vi.unstubAllGlobals());

it('opens IPA in the same group topic when an admin registers only the phrase', async () => {
    const bot = fixture();
    bot.records.set('config:global', JSON.stringify({ settings: { allowAllUsers: true } }));
    await bot.send('', ADMIN, {
        chat: ownerChat,
        document: { file_id: 'ipa-file', file_unique_id: 'ipa-unique-id', file_name: 'App.ipa' },
    });
    await bot.send('/tukhoa xin ipa', ADMIN, { chat: ownerChat });
    expect(bot.reply()).toContain('em mở kho IPA');
    expect(bot.records.has(`group:management:${shareChat.id}:enabled`)).toBe(false);
    const before = bot.calls.length;
    await bot.send('Anh ơi cho em xin ipa với');
    await bot.send('xin ipabc', MEMBER, { chat: shareChat });
    expect(bot.calls).toHaveLength(before);
    for (const text of [
        'Anh ơi cho em xin IPA với!',
        'Chị ơi, cho em xin file IPA với ạ!',
        'Em cần #XIN_IPA để cài thử nha.',
        'Ai cho em xin 【ＩＰＡ】 với?',
    ]) {
        const previousCalls = bot.calls.length;
        await bot.send(text, MEMBER, { chat: shareChat, message_thread_id: 15 });
        expect(bot.calls).toHaveLength(previousCalls + 1);
        expect(bot.calls.at(-1)).toMatchObject({
            method: 'sendMessage',
            payload: {
                chat_id: shareChat.id,
                message_thread_id: 15,
                text: expect.stringContaining('Kho IPA của em'),
                reply_markup: {
                    inline_keyboard: [[{ text: 'App.ipa', callback_data: expect.stringMatching(/^ipa:file:/) }]],
                },
            },
        });
    }
    await bot.send('/quanlynhom tat', ADMIN, { chat: ownerChat });
    const paused = bot.calls.length;
    await bot.send('xin ipa', MEMBER, { chat: shareChat });
    expect(bot.calls).toHaveLength(paused);
    await bot.send('/quanlynhom bat', ADMIN, { chat: ownerChat });
    await bot.send('/xoatukhoa xin ipa', ADMIN, { chat: ownerChat });
    const removed = bot.calls.length;
    await bot.send('xin ipa', MEMBER, { chat: shareChat });
    expect(bot.calls).toHaveLength(removed);
});

it('uses current rules for known intents and drafts other replies once without group messages', async () => {
    const bot = fixture();
    bot.records.set(
        'config:global',
        JSON.stringify({
            settings: { allowAllUsers: true },
            defaultChatProvider: 'mock-chat',
            chatProviders: [
                {
                    id: 'mock-chat',
                    enabled: true,
                    protocol: 'chat-completions',
                    baseUrl: 'https://model.example/v1',
                    apiKey: 'test-only',
                    model: 'mock-model',
                    models: ['mock-model'],
                },
            ],
        }),
    );
    await bot.send('/tukhoa cho xin nội quy', ADMIN);
    await bot.send('/datnoiquy Nhớ chào nhau trước nhé.', ADMIN);
    await bot.send('Mọi người cho xin bản NOi-QUY với ạ!', MEMBER);
    expect(bot.reply()).toBe('Nhớ chào nhau trước nhé.');
    expect(bot.calls.some(call => call.method === 'completions')).toBe(false);
    await bot.send('/tukhoa lịch sinh hoạt', ADMIN);
    expect(bot.reply()).toContain('Anh muốn em giải đáp phần nào, ne~?');
    await bot.send('Cho em hỏi lịch sinh hoạt tuần này', MEMBER);
    expect(bot.reply()).toBe('Anh muốn em giải đáp phần nào, ne~?');
    await bot.send('lịch sinh hoạt', MEMBER);
    expect(bot.reply()).toBe('Anh muốn em giải đáp phần nào, ne~?');
    const requests = bot.calls.filter(call => call.method === 'completions');
    expect(requests).toHaveLength(1);
    const messages = JSON.stringify(requests[0].payload.messages);
    expect(messages).toContain('lịch sinh hoạt');
    expect(messages).not.toContain('tuần này');
});

it('uses the private panel to configure keywords and remove both custom and default blocked words', async () => {
    const bot = fixture();
    const prefix = `group:management:${shareChat.id}:`;
    const select = (items: Telegram.InlineKeyboardButton[], label: string) => {
        const item = items.find(button => button.text.includes(label));
        if (!item || !('callback_data' in item) || !item.callback_data) throw Error(`Missing button ${label}`);
        expect(new TextEncoder().encode(item.callback_data).length).toBeLessThanOrEqual(64);
        return item.callback_data;
    };
    await bot.send('/start', ADMIN, { chat: ownerChat });
    const welcome = bot.calls.at(-1)?.payload.reply_markup as Telegram.InlineKeyboardMarkup;
    expect(select(welcome.inline_keyboard.flat(), 'Quản trị nhóm')).toBe('gp:home');
    const home = await bot.tap('gp:home');
    const keywords = await bot.tap(select(home, 'Từ khóa'));
    await bot.tap(select(keywords, 'Thêm từ khóa'));
    const prompt = bot.calls.at(-1)?.payload;
    expect(prompt?.reply_markup).toMatchObject({ force_reply: true });
    const reply = {
        ...bot.target(123),
        chat: ownerChat,
        from: { ...bot.member(123), is_bot: true },
        message_id: 802,
        text: String(prompt?.text),
    };
    await bot.send('xin ipa | Anh ghé kho của em nha!', ADMIN, { chat: ownerChat, reply_to_message: reply });
    expect(bot.records.get(`${prefix}keyword:xin ipa`)).toBe('Anh ghé kho của em nha!');
    await bot.send('/khoatu ajunk', ADMIN, { chat: ownerChat });
    const blocked = await bot.tap(select(home, 'Từ cấm'));
    const words = await bot.tap(select(blocked, 'Gỡ từ cấm'));
    const removal = select(words, 'Gỡ · ajunk');
    await bot.tap(removal, MEMBER, { id: MEMBER, type: 'private', first_name: 'Minh' });
    expect(bot.records.get(`${prefix}blocked:ajunk`)).toBe('1');
    const refreshed = await bot.tap(removal);
    expect(bot.reply()).toContain('Em gỡ “ajunk”');
    expect(refreshed.some(button => button.text === 'Gỡ · ajunk')).toBe(false);
    expect(bot.records.has(`${prefix}blocked:ajunk`)).toBe(false);
    const defaultWord = select(refreshed, 'Gỡ · cặc');
    await bot.tap(defaultWord);
    expect(bot.records.get(`${prefix}allowed-word:cặc`)).toBe('1');
    await bot.send('/khoatu cặc', ADMIN, { chat: ownerChat });
    expect(bot.records.has(`${prefix}allowed-word:cặc`)).toBe(false);
    await bot.send(`/ketnoinhom ${GROUP}`, ADMIN, { chat: ownerChat });
    await bot.tap(defaultWord);
    expect(bot.calls.at(-1)?.payload.text).toContain('đổi nhóm');
    await bot.send('khac | Không đổi nhóm mới', ADMIN, { chat: ownerChat, reply_to_message: reply });
    expect(bot.reply()).toContain('đổi nhóm');
    expect(bot.records.has(`group:management:${GROUP}:keyword:khac`)).toBe(false);
});

it('configures Share đồ chùa from the owner’s private chat and uses the new rules in the group', async () => {
    const bot = fixture();
    const prefix = `group:management:${shareChat.id}:`;
    await bot.send('/ketnoinhom', ADMIN, { chat: ownerChat });
    expect(bot.reply()).toContain(shareChat.title);
    await bot.send('/quanlynhom bat', ADMIN, { chat: ownerChat });
    await bot.send('/tukhoa thử tính năng | Em nghe đây!', ADMIN, { chat: ownerChat });
    await bot.send('/khoatu link rác', ADMIN, { chat: ownerChat });
    await bot.send('/datnoiquy Đọc kỹ trước khi chia sẻ.', ADMIN, { chat: ownerChat });
    expect(bot.records.get(`${prefix}keyword:thử tính năng`)).toBe('Em nghe đây!');
    expect(bot.records.get(`${prefix}blocked:link rác`)).toBe('1');
    expect(bot.calls.filter(call => call.method === 'sendMessage').every(call => call.payload.chat_id === ADMIN)).toBe(
        true,
    );
    await bot.send('thử tính năng', MEMBER, { chat: shareChat });
    expect(bot.calls.at(-1)?.payload).toMatchObject({ chat_id: shareChat.id, text: 'Em nghe đây!' });
    await bot.send('/noiquy', MEMBER, { chat: shareChat });
    expect(bot.reply()).toBe('Đọc kỹ trước khi chia sẻ.');
});

it('checks the owner role and targets the selected group for private message and member actions', async () => {
    const bot = fixture();
    await bot.send(`/ketnoinhom ${GROUP}`, ADMIN, { chat: ownerChat });
    expect(bot.reply()).toContain('Em đã kết nối');
    await bot.send('/datnoiquy Nội quy của nhóm thử.', ADMIN, { chat: ownerChat });
    expect(bot.records.get(`group:management:${GROUP}:rules`)).toBe('Nội quy của nhóm thử.');
    expect(bot.records.has(`group:management:${shareChat.id}:rules:ipa-free`)).toBe(false);
    await bot.send('/xoa https://t.me/c/4419741802/15', ADMIN, { chat: ownerChat });
    expect(bot.calls.some(call => call.method === 'deleteMessage')).toBe(false);
    await bot.send('/xoa https://t.me/c/123/7/15', ADMIN, { chat: ownerChat });
    expect(bot.calls).toContainEqual({ method: 'deleteMessage', payload: { chat_id: GROUP, message_id: 15 } });
    await bot.send('/video', ADMIN, {
        chat: ownerChat,
        reply_to_message: {
            ...bot.target(ADMIN),
            chat: ownerChat,
            document: { file_id: 'clip', file_unique_id: 'clip-id', file_name: 'clip.mp4', mime_type: 'video/mp4' },
        },
    });
    expect(bot.calls).toContainEqual({
        method: 'copyMessage',
        payload: { chat_id: GROUP, from_chat_id: ADMIN, message_id: 500 },
    });
    await bot.send(`/ban ${MEMBER}`, ADMIN, { chat: ownerChat });
    expect(bot.calls).toContainEqual({ method: 'banChatMember', payload: { chat_id: GROUP, user_id: MEMBER } });
    bot.demoted.add(ADMIN);
    await bot.send('/datchao Lời chào mới', ADMIN, { chat: ownerChat });
    expect(bot.reply()).toContain('quyền admin');
    expect(bot.records.has(`group:management:${GROUP}:welcome`)).toBe(false);
});

it('removes the owner’s command before sending a standalone reply in the same topic', async () => {
    const bot = fixture();
    bot.records.set('config:global', JSON.stringify({ settings: { allowAllUsers: true } }));
    await bot.send('/noiquy', ADMIN, { message_thread_id: 12 });
    expect(bot.calls.map(call => call.method)).toEqual(['deleteMessage', 'sendMessage']);
    expect(bot.calls[0].payload).toEqual({ chat_id: GROUP, message_id: 1 });
    expect(bot.calls[1].payload).toMatchObject({ chat_id: GROUP, message_thread_id: 12 });
    expect(bot.calls[1].payload).not.toHaveProperty('reply_parameters');
    await bot.send('/noiquy', MEMBER);
    expect(bot.calls.at(-1)?.payload).toMatchObject({ reply_parameters: { message_id: 2 } });
    await bot.send('/noiquy@other_bot', ADMIN);
    await bot.send('/khongbietlenh', ADMIN);
    await bot.send('Tin nhắn thường', ADMIN);
    expect(bot.calls.filter(call => call.method === 'deleteMessage')).toHaveLength(1);
    await bot.send('/new', ADMIN);
    expect(bot.calls.slice(-2).map(call => call.method)).toEqual(['deleteMessage', 'sendMessage']);
    expect(bot.reply()).toContain('cuộc trò chuyện mới');
});

it('replies normally when Telegram does not let the bot remove the owner’s command', async () => {
    const bot = fixture(false);
    await bot.send('/noiquy@group_test_bot', ADMIN);
    expect(bot.calls.slice(-2).map(call => call.method)).toEqual(['deleteMessage', 'sendMessage']);
    expect(bot.calls.at(-1)?.payload).toMatchObject({ reply_parameters: { message_id: 1 } });
});

it('greets new members and then posts the supplied Share đồ chùa rules in the same chat', async () => {
    const bot = fixture();
    const chat = { id: SHARE_DO_CHUA_ID, type: 'supergroup', title: 'Share đồ chùa' } as const;
    const prefix = `group:management:${chat.id}:`;
    bot.records.set(`${prefix}rules`, 'Nội quy trước đó.');
    bot.records.set(`${prefix}welcome`, '🌸 Chào {ten} đến với {nhom}!');
    bot.records.set(`${prefix}welcome:with-rules`, 'Lời chào cũ trong nhóm.');
    await bot.send('', ADMIN, { chat, new_chat_members: [bot.member(MEMBER, 'Tuấn')], message_thread_id: 9 });
    const sent = bot.calls.filter(call => call.method === 'sendMessage').map(call => call.payload);
    expect(sent).toEqual([
        {
            chat_id: chat.id,
            message_thread_id: 9,
            text: expect.stringContaining('Chào Tuấn, kéo ghế vào Share đồ chùa'),
        },
        { chat_id: chat.id, message_thread_id: 9, text: SHARE_DO_CHUA_RULES },
    ]);
    expect(sent[0].text).toContain('/ipa');
    expect(sent[0].text).toContain('youkoso!');
    expect(sent[0].text).toContain('tin nhắn tiếp theo');
    await bot.send('/noiquy', MEMBER, { chat });
    expect(bot.reply()).toBe(SHARE_DO_CHUA_RULES);
    await bot.send('/datnoiquy Nội quy mới.', ADMIN, { chat });
    await bot.send('/datchao Chào {ten}, nhóm mình có trà nè!', ADMIN, { chat });
    await bot.send('', ADMIN, { chat, new_chat_members: [bot.member(MEMBER)] });
    expect(bot.calls.filter(call => call.method === 'sendMessage').at(-2)?.payload.text).toBe(
        'Chào Minh, nhóm mình có trà nè!',
    );
    expect(bot.reply()).toBe('Nội quy mới.');
    await bot.send('/quanlynhom tat', ADMIN, { chat });
    const before = bot.calls.length;
    await bot.send('', ADMIN, { chat, new_chat_members: [bot.member(MEMBER)] });
    expect(bot.calls).toHaveLength(before);
});

it('bans by a known Vietnamese name immediately and can unban by username without a reply', async () => {
    const bot = fixture();
    bot.members.set(MEMBER, { ...bot.member(MEMBER, 'Tuấn'), last_name: 'Nguyễn', username: 'tuan_n' });
    await bot.send('Chào nhóm');
    await bot.send('/ban Tuan', ADMIN);
    expect(bot.calls.find(call => call.method === 'banChatMember')?.payload).toEqual({
        chat_id: GROUP,
        user_id: MEMBER,
    });
    expect(bot.reply()).toContain('Cạch! Em đá đít Tuấn Nguyễn ra khỏi nhóm rồi, yo~');
    expect(bot.reply()).toContain(`/unban ${MEMBER}`);
    await bot.send('/unban @tuan_n', ADMIN);
    expect(bot.calls.find(call => call.method === 'unbanChatMember')?.payload).toEqual({
        chat_id: GROUP,
        user_id: MEMBER,
        only_if_banned: true,
    });
});

it('rejects ambiguous names and accepts an explicit ID or Telegram user mention', async () => {
    const bot = fixture();
    const otherId = 106;
    bot.members.set(MEMBER, { ...bot.member(MEMBER, 'Tuấn'), last_name: 'Nguyễn' });
    bot.members.set(otherId, { ...bot.member(otherId, 'Tuấn'), last_name: 'Trần' });
    await bot.send('Chào nhóm');
    await bot.send('Chào mọi người', otherId);
    await bot.send('/ban Tuan', ADMIN);
    expect(bot.reply()).toContain('trùng tên');
    expect(bot.calls.some(call => call.method === 'banChatMember')).toBe(false);
    await bot.send(`/mute ${otherId} 5`, ADMIN);
    expect(bot.calls.find(call => call.method === 'restrictChatMember')?.payload).toMatchObject({ user_id: otherId });
    const mentioned = bot.member(107, 'Bình');
    await bot.send('/ban Bình', ADMIN, { entities: [{ type: 'text_mention', offset: 5, length: 4, user: mentioned }] });
    expect(bot.calls.find(call => call.method === 'banChatMember')?.payload).toMatchObject({ user_id: 107 });
});

it('isolates Vietnamese rules, welcomes, and contextual keyword replies per opt-in group', async () => {
    const bot = fixture();
    await bot.send('/quanlynhom bat');
    expect(bot.reply()).toContain('cho admin');
    await bot.send('/quanlynhom bat', ADMIN);
    expect(bot.reply()).toContain('Em bật quản lý nhóm');
    expect(ENV.I18N.command.new.new_chat_start).toContain('cuộc trò chuyện mới');
    expect(ENV.CONFIG.settings.systemInitMessage).toContain('tiếng Việt');
    await bot.send('/datnoiquy Tôn trọng thành viên khác.', ADMIN);
    await bot.send('/noiquy');
    expect(bot.reply()).toBe('Tôn trọng thành viên khác.');
    await bot.send('/noiquy', MEMBER, { chat: { id: GROUP - 1, title: 'Nhóm khác', type: 'supergroup' } });
    expect(bot.reply()).toContain('bật tính năng trong nhóm');
    await bot.send('/datchao Chào {ten} ở {nhom}!', ADMIN);
    await bot.send('', ADMIN, { new_chat_members: [bot.member(MEMBER, 'Linh')] });
    expect(bot.reply()).toBe('Chào Linh ở Nhóm thử!');
    await bot.send('/tukhoa bảng giá | Xem giá trong bot nhé.', ADMIN);
    await bot.send('Có BẢNG GIÁ không?');
    expect(bot.reply()).toBe('Xem giá trong bot nhé.');
    await bot.send('/xoatukhoa bảng giá', ADMIN);
    const before = bot.calls.length;
    await bot.send('Có bảng giá không?');
    expect(bot.calls).toHaveLength(before);
});

it('counts warnings and limits mute and ban to group admins with restriction rights', async () => {
    const bot = fixture();
    await bot.send('/quanlynhom bat', ADMIN);
    const reply_to_message = bot.target(MEMBER);
    await bot.send('/ban', LIMITED_ADMIN, { reply_to_message });
    expect(bot.reply()).toContain('cần quyền Hạn chế thành viên');
    await bot.send('/ban', ADMIN, { reply_to_message: bot.target(OTHER_ADMIN) });
    expect(bot.reply()).toContain('với thành viên thường');
    expect(bot.calls.some(call => call.method === 'banChatMember')).toBe(false);
    await bot.send('/canhcao Không đúng nội quy', ADMIN, { reply_to_message });
    await bot.send('/canhcao', ADMIN, { reply_to_message });
    expect(bot.reply()).toContain('cảnh cáo lần 2');
    await bot.send('/mute 5', ADMIN, { reply_to_message });
    expect(bot.reply()).toBe('🤫 Suỵt~ Em bịt miệng Minh 5 phút. Cho cái miệng đi uống trà sữa, nhớ dặn ít đá, ne~ 🧋');
    await bot.send('/unmute', ADMIN, { reply_to_message });
    expect(
        bot.calls.filter(call => call.method === 'restrictChatMember').map(call => call.payload.permissions),
    ).toEqual([{ can_send_messages: false }, expect.objectContaining({ can_send_messages: true })]);
    await bot.send('/ban', ADMIN, { reply_to_message });
    await bot.send(`/unban ${MEMBER}`, ADMIN);
    expect(bot.calls.find(call => call.method === 'unbanChatMember')?.payload).toMatchObject({
        chat_id: GROUP,
        user_id: MEMBER,
        only_if_banned: true,
    });
    await bot.send('/nhatky');
    expect(bot.reply()).toContain('cho admin');
    await bot.send('/nhatky', ADMIN);
    expect(bot.reply()).toContain('Cấm khỏi nhóm');
});

it('deletes messages containing terms a group admin has blocked and keeps a moderation record', async () => {
    const bot = fixture();
    await bot.send('/quanlynhom bat', ADMIN);
    await bot.send('/khoatu quảng cáo', LIMITED_ADMIN);
    expect(bot.reply()).toContain('cần quyền Xóa');
    await bot.send('/khoatu quảng cáo', ADMIN);
    expect(bot.reply()).toContain('vào danh sách từ cấm');
    const beforeFilter = bot.calls.filter(call => call.method === 'deleteMessage').length;
    await bot.send('Đây là QUẢNG CÁO.');
    expect(bot.calls.filter(call => call.method === 'deleteMessage')).toHaveLength(beforeFilter + 1);
    await bot.send('', MEMBER, { caption: 'Tiếp tục quảng cáo ở chú thích.' });
    expect(bot.calls.filter(call => call.method === 'deleteMessage')).toHaveLength(beforeFilter + 2);
    await bot.send('Bài của quản trị viên có từ quảng cáo.', ADMIN);
    expect(bot.calls.filter(call => call.method === 'deleteMessage')).toHaveLength(beforeFilter + 2);
    await bot.send('/nhatky', ADMIN);
    expect(bot.reply()).toContain('Lọc từ khóa');
    await bot.send('/mokoatu quảng cáo', ADMIN);
    const deletions = bot.calls.filter(call => call.method === 'deleteMessage').length;
    await bot.send('Lại quảng cáo.');
    expect(bot.calls.filter(call => call.method === 'deleteMessage')).toHaveLength(deletions);
});

it('runs individual member and message actions only with the corresponding Telegram permissions', async () => {
    const bot = fixture();
    const reply_to_message = bot.target(MEMBER);
    await bot.send('/kiemtra', ADMIN, { reply_to_message });
    expect(bot.reply()).toContain('Thành viên cũ');
    await bot.send('/settag Review', LIMITED_ADMIN, { reply_to_message });
    expect(bot.reply()).toContain('quyền Quản lý tag');
    await bot.send('/settag 📱', ADMIN, { reply_to_message });
    expect(bot.reply()).toContain('tối đa 16 ký tự');
    expect(bot.calls.some(call => call.method === 'setChatMemberTag')).toBe(false);
    await bot.send('/settag Review', ADMIN, { reply_to_message });
    await bot.send('/xoatag', ADMIN, { reply_to_message });
    expect(bot.calls.filter(call => call.method === 'setChatMemberTag').map(call => call.payload)).toEqual([
        { chat_id: GROUP, user_id: MEMBER, tag: 'Review' },
        { chat_id: GROUP, user_id: MEMBER, tag: '' },
    ]);
    await bot.send('/kick', ADMIN, { reply_to_message });
    expect(bot.calls.find(call => call.method === 'unbanChatMember')?.payload).toEqual({
        chat_id: GROUP,
        user_id: MEMBER,
        only_if_banned: false,
    });
    const beforeDelete = bot.calls.length;
    await bot.send('/xoa', MEMBER, { reply_to_message });
    expect(bot.calls.slice(beforeDelete).some(call => call.method === 'deleteMessage')).toBe(false);
    await bot.send('/xoa', ADMIN, { reply_to_message });
    expect(bot.calls.slice(beforeDelete).find(call => call.method === 'deleteMessage')?.payload).toEqual({
        chat_id: GROUP,
        message_id: reply_to_message.message_id,
    });
    expect(bot.calls.slice(-3).map(call => call.method)).toEqual(['deleteMessage', 'deleteMessage', 'sendMessage']);
});

it('copies a video only after an admin explicitly replies and keeps it in the same topic', async () => {
    const bot = fixture();
    const video = {
        ...bot.target(MEMBER),
        video: { file_id: 'fake-video', file_unique_id: 'test', width: 320, height: 240, duration: 6 },
    };
    await bot.send('/video', MEMBER, { reply_to_message: video });
    await bot.send('/video', ADMIN, { reply_to_message: { ...video, has_protected_content: true } });
    expect(bot.calls.some(call => call.method === 'copyMessage')).toBe(false);
    expect(bot.reply()).toContain('đang được bảo vệ');
    await bot.send('/video Video cho nhóm', ADMIN, { reply_to_message: video, message_thread_id: 12 });
    expect(bot.calls.find(call => call.method === 'copyMessage')?.payload).toEqual({
        chat_id: GROUP,
        from_chat_id: GROUP,
        message_id: video.message_id,
        message_thread_id: 12,
        caption: 'Video cho nhóm',
    });
});
