import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { createTelegramBotAPI, MessageSender } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat } from '../auth';
import { RULES_SAMPLE } from '../toolkit/content';

type BotAPI = ReturnType<typeof createTelegramBotAPI>;

export const GROUP_COMMAND_DESCRIPTIONS = {
    noiquy: 'Xem nội quy nhóm',
    quanlynhom: 'Bật hoặc tắt quản lý nhóm',
    datnoiquy: 'Đặt nội quy nhóm',
    datchao: 'Đặt lời chào thành viên mới',
    tukhoa: 'Thêm câu trả lời theo từ khóa',
    xoatukhoa: 'Xóa câu trả lời theo từ khóa',
    canhcao: 'Cảnh cáo thành viên qua tin nhắn trả lời',
    mute: 'Hạn chế quyền nhắn của thành viên',
    unmute: 'Mở lại quyền nhắn của thành viên',
    ban: 'Cấm thành viên khỏi nhóm',
    unban: 'Gỡ cấm theo ID thành viên',
    nhatky: 'Xem các thao tác quản trị gần đây',
    khoatu: 'Chặn từ khóa trong nhóm',
    mokoatu: 'Gỡ từ khóa bị chặn',
    tucam: 'Xem các từ khóa đang bị chặn',
};
const restrictionCommands = new Set(['ban', 'unban', 'mute', 'unmute']);
const keywordCache = new Map<string, { expiresAt: number; keys: string[] }>();

export const GROUP_MANAGEMENT_HELP = [
    '/noiquy — Xem nội quy',
    '',
    'Dành cho quản trị viên',
    '/quanlynhom bat — Bật quản lý nhóm',
    '/datnoiquy <nội dung> — Đặt nội quy',
    '/datchao <lời chào> — Có thể dùng {ten}, {nhom}. Gửi /datchao tat để tắt.',
    '/tukhoa <từ khóa> | <câu trả lời> — Đặt câu trả lời tự động',
    '/xoatukhoa <từ khóa> — Xóa câu trả lời tự động',
    '/khoatu <từ khóa> và /mokoatu <từ khóa> — Quản lý từ bị chặn',
    '/tucam — Xem từ đang bị chặn',
    '/canhcao [lý do] — Trả lời tin nhắn của thành viên để cảnh cáo',
    '/mute [số phút] và /unmute — Trả lời tin nhắn để hạn chế hoặc mở lại quyền nhắn',
    '/ban và /unban <ID> — Trả lời tin nhắn để cấm, dùng ID để gỡ cấm',
    '/nhatky — Xem thao tác quản trị trong 7 ngày gần nhất',
    '/quanlynhom tat — Tắt quản lý nhóm',
].join('\n');

const groupWelcome = 'Chào {ten}, mừng bạn đến với {nhom}! Gõ /noiquy để xem nội quy.';
const memberPermissions: Telegram.ChatPermissions = {
    can_send_messages: true,
    can_send_audios: true,
    can_send_documents: true,
    can_send_photos: true,
    can_send_videos: true,
    can_send_video_notes: true,
    can_send_voice_notes: true,
    can_send_polls: true,
    can_send_other_messages: true,
    can_add_web_page_previews: true,
    can_react_to_messages: true,
    can_edit_tag: true,
    can_change_info: true,
    can_invite_users: true,
    can_pin_messages: true,
    can_manage_topics: true,
};

function normalizeKeyword(text: string): string {
    return text
        .normalize('NFC')
        .toLocaleLowerCase('vi')
        .replace(/[^\p{L}\p{M}\p{N}_]+/gu, ' ')
        .trim();
}

async function matchingKeys(prefix: string): Promise<{ name: string; metadata?: unknown }[]> {
    const database = ENV.DATABASE;
    const keys: { name: string; metadata?: unknown }[] = [];
    let cursor: string | undefined;
    do {
        const page = await database.list!({ prefix, cursor });
        keys.push(...page.keys);
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return keys;
}

async function keywordKeys(prefix: string): Promise<string[]> {
    const cached = keywordCache.get(prefix);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.keys;
    }
    const keys = (await matchingKeys(prefix)).map(entry => entry.name).sort((a, b) => b.length - a.length);
    if (keywordCache.size >= 64) {
        const oldest = keywordCache.keys().next().value;
        if (oldest) {
            keywordCache.delete(oldest);
        }
    }
    keywordCache.set(prefix, { expiresAt: Date.now() + 120_000, keys });
    return keys;
}

async function chatMember(
    api: BotAPI,
    chatId: number,
    userId: number,
): Promise<{ status?: string; can_restrict_members?: boolean; can_delete_messages?: boolean } | undefined> {
    const response = await api.getChatMember({ chat_id: chatId, user_id: userId });
    if (!response.ok) {
        return undefined;
    }
    const data = (await response.json()) as {
        ok?: boolean;
        result?: { status?: string; can_restrict_members?: boolean; can_delete_messages?: boolean };
    };
    return data.ok ? data.result : undefined;
}

function isAdministrator(status: string | undefined): boolean {
    return status === 'administrator' || status === 'creator';
}

function userName(user: Telegram.User): string {
    return [user.first_name, user.last_name].filter(Boolean).join(' ');
}

interface ModerationEntry {
    action: string;
    actor: number;
    target: number;
    date: number;
}

async function logModeration(prefix: string, action: string, target: number, message: Telegram.Message) {
    const actor = message.from?.id;
    if (actor) {
        const entry: ModerationEntry = { action, target, actor, date: message.date };
        const key = `${prefix}log:${String(message.date).padStart(12, '0')}:${message.message_id}`;
        await ENV.DATABASE.put(key, '1', { metadata: entry, expirationTtl: 7 * 24 * 60 * 60 }).catch(() => undefined);
    }
}

async function moderate(
    action: string,
    args: string,
    message: Telegram.Message,
    api: BotAPI,
    sender: MessageSender,
    prefix: string,
): Promise<Response> {
    const target = message.reply_to_message?.from;
    const targetId = action === 'unban' && /^[1-9]\d{0,15}$/.test(args) ? Number(args) : target?.id;
    if (!targetId || !Number.isSafeInteger(targetId) || target?.is_bot || targetId === message.from?.id) {
        return sender.sendPlainText(
            action === 'unban'
                ? 'Dùng /unban <ID thành viên>.'
                : 'Hãy trả lời tin nhắn của thành viên cần xử lý rồi gửi lệnh.',
        );
    }
    const chatId = message.chat.id;
    const params = { chat_id: chatId, user_id: targetId };
    const status = (await chatMember(api, chatId, targetId))?.status;
    if (!status) {
        return sender.sendPlainText('Bot chưa xác minh được thành viên. Hãy kiểm tra quyền quản trị của bot.');
    }
    if (isAdministrator(status)) {
        return sender.sendPlainText('Lệnh này chỉ áp dụng cho thành viên thường.');
    }
    const name = target && target.id === targetId ? userName(target) : `ID ${targetId}`;
    if (action === 'canhcao') {
        const warningPrefix = `${prefix}warn:${targetId}:`;
        const key = `${warningPrefix}${message.message_id}`;
        await ENV.DATABASE.put(key, '1');
        const history = await matchingKeys(warningPrefix);
        const count = new Set([...history.map(entry => entry.name), key]).size;
        const reason = args ? `\nLý do: ${args.slice(0, 500)}` : '';
        await logModeration(prefix, action, targetId, message);
        return sender.sendPlainText(`⚠️ ${name} nhận cảnh cáo lần ${count}.${reason}`);
    }
    let response: Response;
    let confirmation: string;
    if (action === 'ban') {
        response = await api.banChatMember(params);
        confirmation = `Đã cấm ${name} khỏi nhóm. ID để gỡ cấm: ${targetId}.`;
    } else if (action === 'unban') {
        if (status !== 'kicked') {
            return sender.sendPlainText('Thành viên này hiện không bị cấm.');
        }
        response = await api.unbanChatMember({ ...params, only_if_banned: true });
        confirmation = `Đã gỡ cấm ${name}. Thành viên có thể tham gia lại.`;
    } else {
        if (message.chat.type !== 'supergroup') {
            return sender.sendPlainText('Telegram chỉ hỗ trợ mute thành viên trong supergroup.');
        }
        const mute = action === 'mute';
        const minutes = args ? Number(args) : 10;
        if (mute && (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080)) {
            return sender.sendPlainText('Dùng /mute <số phút> từ 1 đến 10080. Mặc định là 10 phút.');
        }
        response = await api.restrictChatMember({
            ...params,
            permissions: mute ? { can_send_messages: false } : memberPermissions,
            use_independent_chat_permissions: true,
            ...(mute ? { until_date: Math.floor(Date.now() / 1000) + minutes * 60 } : {}),
        });
        confirmation = mute ? `Đã mute ${name} trong ${minutes} phút.` : `Đã mở lại quyền nhắn cho ${name}.`;
    }
    const result = response.ok && ((await response.json()) as { ok?: boolean }).ok;
    if (result) {
        await logModeration(prefix, action, targetId, message);
    }
    return sender.sendPlainText(
        result ? confirmation : 'Telegram từ chối thao tác. Hãy kiểm tra quyền quản trị của bot.',
    );
}

export async function handleGroupManagement(update: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    const message = update.message;
    if (!message || !isGroupChat(message.chat.type) || !ENV.DATABASE?.list) {
        return null;
    }
    const text = message.text?.trim() || '';
    const match = /^\/([a-z]+)(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i.exec(text);
    const command = match?.[1]?.toLowerCase() || '';
    const args = match?.[3]?.trim() || '';
    if (text.startsWith('/') && !Object.hasOwn(GROUP_COMMAND_DESCRIPTIONS, command)) {
        return null;
    }
    if (!message.new_chat_members?.length && !text && !message.photo && !message.caption) {
        return null;
    }
    const prefix = `group:management:${message.chat.id}:`;
    const api = createTelegramBotAPI(context.SHARE_CONTEXT.botToken);
    const sender = MessageSender.fromMessage(context.SHARE_CONTEXT.botToken, message);
    try {
        if (match?.[2]) {
            const bot = await api.getMeWithReturns();
            if (bot.result?.username?.toLowerCase() !== match[2].toLowerCase()) {
                return null;
            }
        }
        const enabled = (await ENV.DATABASE.get(`${prefix}enabled`)) === '1';
        if (!enabled && command !== 'quanlynhom') {
            if (command === 'noiquy') {
                return sender.sendPlainText(
                    `${RULES_SAMPLE}\n\nQuản trị viên dùng /quanlynhom bat để bật tính năng trong nhóm và đặt nội quy riêng.`,
                );
            }
            return command
                ? sender.sendPlainText('Quản trị viên hãy gửi /quanlynhom bat để bật tính năng trong nhóm.')
                : null;
        }
        if (message.new_chat_members?.length) {
            const names = message.new_chat_members.filter(user => !user.is_bot).map(userName);
            const template = (await ENV.DATABASE.get(`${prefix}welcome`)) ?? groupWelcome;
            if (!names.length || !template) {
                return null;
            }
            const title = ('title' in message.chat && message.chat.title) || 'nhóm';
            const welcome = String(template).replace(/\{ten\}|\{nhom\}/g, token =>
                token === '{ten}' ? names.join(', ') : title,
            );
            return sender.sendPlainText(welcome);
        }
        if (!command) {
            if (message.from?.is_bot || message.sender_chat) {
                return null;
            }
            const normal = ` ${normalizeKeyword(text)} `;
            if (text) {
                const blockedPrefix = `${prefix}blocked:`;
                const keywordPrefix = `${prefix}keyword:`;
                const [blockedWords, replyWords] = await Promise.all([
                    keywordKeys(blockedPrefix),
                    keywordKeys(keywordPrefix),
                ]);
                const blocked = blockedWords.find(key => normal.includes(` ${key.slice(blockedPrefix.length)} `));
                if (blocked && message.from) {
                    const member = await chatMember(api, message.chat.id, message.from.id);
                    if (member?.status && !isAdministrator(member.status)) {
                        const removed = await api.deleteMessage({
                            chat_id: message.chat.id,
                            message_id: message.message_id,
                        });
                        if (removed.ok) {
                            await logModeration(prefix, 'loc_tu', message.from.id, message);
                            return removed;
                        }
                    }
                }
                const key = replyWords.find(entry => normal.includes(` ${entry.slice(keywordPrefix.length)} `));
                const reply = key && (await ENV.DATABASE.get(key));
                if (reply) {
                    return sender.sendPlainText(reply);
                }
            }
            const settings = ENV.CONFIG.settings;
            const groupAI =
                settings.allowAllUsers ||
                (settings.groupChatBotEnable && settings.allowedGroupIds.includes(String(message.chat.id)));
            return groupAI ? null : new Response(null);
        }
        if (command === 'noiquy') {
            const rules = await ENV.DATABASE.get(`${prefix}rules`);
            return sender.sendPlainText(rules || RULES_SAMPLE);
        }
        if (command === 'quanlynhom' && !args) {
            return sender.sendPlainText(enabled ? GROUP_MANAGEMENT_HELP : 'Gửi /quanlynhom bat để bật quản lý nhóm.');
        }
        const caller = message.from;
        if (!caller || caller.is_bot || message.sender_chat) {
            return sender.sendPlainText('Lệnh này dành cho quản trị viên gửi bằng tài khoản cá nhân.');
        }
        const role = await chatMember(api, message.chat.id, caller.id);
        if (!isAdministrator(role?.status)) {
            return sender.sendPlainText('Lệnh này dành cho quản trị viên.');
        }
        if (restrictionCommands.has(command) && role?.status !== 'creator' && !role?.can_restrict_members) {
            return sender.sendPlainText('Bạn cần quyền hạn chế thành viên để dùng lệnh này.');
        }
        switch (command) {
            case 'nhatky': {
                const entries = (await matchingKeys(`${prefix}log:`))
                    .map(entry => entry.metadata as ModerationEntry | undefined)
                    .filter(entry => entry !== undefined)
                    .sort((a, b) => b.date - a.date)
                    .slice(0, 10);
                const labels: Record<string, string> = {
                    canhcao: 'Cảnh cáo',
                    mute: 'Hạn chế nhắn',
                    unmute: 'Mở quyền nhắn',
                    ban: 'Cấm khỏi nhóm',
                    unban: 'Gỡ cấm',
                    loc_tu: 'Lọc từ khóa',
                };
                const lines = entries.map(
                    entry =>
                        `${new Date(entry.date * 1000).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} · ${labels[entry.action] ?? entry.action} · ID ${entry.target}${entry.action === 'loc_tu' ? '' : ` · bởi ${entry.actor}`}`,
                );
                return sender.sendPlainText(
                    lines.length
                        ? `📋 Nhật ký nhóm\n\n${lines.join('\n')}`
                        : '📋 Nhật ký nhóm\n\nCảnh cáo, hạn chế nhắn và lọc từ khóa sẽ hiện ở đây khi nhóm có thao tác.\n\nDòng mẫu: Hạn chế nhắn · ID thành viên · Người thực hiện.',
                );
            }
            case 'tucam': {
                const block = `${prefix}blocked:`;
                const words = (await keywordKeys(block)).map(key => key.slice(block.length)).slice(0, 30);
                return sender.sendPlainText(
                    words.length
                        ? `Từ đang bị chặn\n• ${words.join('\n• ')}`
                        : 'Nhóm chưa chặn từ nào. Quản trị viên có thể thử với một cụm cụ thể như /khoatu mời vay nhanh.',
                );
            }
            case 'khoatu':
            case 'mokoatu': {
                if (role?.status !== 'creator' && !role?.can_delete_messages) {
                    return sender.sendPlainText('Bạn cần quyền xóa tin nhắn để cấu hình bộ lọc từ.');
                }
                const word = normalizeKeyword(args);
                if (!word || word.length > 60) {
                    return sender.sendPlainText(`Dùng /${command} từ khóa (tối đa 60 ký tự).`);
                }
                const block = `${prefix}blocked:`;
                if (command === 'khoatu') {
                    await ENV.DATABASE.put(block + word, '1');
                } else {
                    await ENV.DATABASE.delete(block + word);
                }
                keywordCache.delete(block);
                return sender.sendPlainText(command === 'khoatu' ? `Đã chặn “${word}”.` : `Đã gỡ chặn “${word}”.`);
            }
            case 'quanlynhom':
                if (args === 'bat') {
                    await ENV.DATABASE.put(`${prefix}enabled`, '1');
                    return sender.sendPlainText(`Đã bật quản lý nhóm.\n\n${GROUP_MANAGEMENT_HELP}`);
                }
                if (args === 'tat') {
                    await ENV.DATABASE.delete(`${prefix}enabled`);
                    return sender.sendPlainText('Đã tắt quản lý nhóm.');
                }
                return sender.sendPlainText('Dùng /quanlynhom bat hoặc /quanlynhom tat.');
            case 'datnoiquy':
            case 'datchao': {
                if (!args || args.length > 1500) {
                    return sender.sendPlainText(`Dùng /${command} <nội dung tối đa 1500 ký tự>.`);
                }
                const rules = command === 'datnoiquy';
                await ENV.DATABASE.put(`${prefix}${rules ? 'rules' : 'welcome'}`, !rules && args === 'tat' ? '' : args);
                return sender.sendPlainText(rules ? 'Đã lưu nội quy.' : 'Đã cập nhật lời chào.');
            }
            case 'tukhoa':
            case 'xoatukhoa': {
                const separator = args.indexOf('|');
                const add = command === 'tukhoa';
                const keyword = normalizeKeyword(add ? args.slice(0, Math.max(0, separator)) : args);
                const reply = add && separator !== -1 ? args.slice(separator + 1).trim() : '';
                if (!keyword || keyword.length > 60 || (add && (!reply || reply.length > 1500))) {
                    return sender.sendPlainText(
                        add ? 'Dùng /tukhoa từ khóa | câu trả lời.' : 'Dùng /xoatukhoa từ khóa.',
                    );
                }
                const keywordPrefix = `${prefix}keyword:`;
                const key = `${keywordPrefix}${keyword}`;
                if (add) {
                    await ENV.DATABASE.put(key, reply);
                    keywordCache.delete(keywordPrefix);
                    return sender.sendPlainText(`Đã lưu câu trả lời cho “${keyword}”.`);
                }
                await ENV.DATABASE.delete(key);
                keywordCache.delete(keywordPrefix);
                return sender.sendPlainText(`Đã xóa câu trả lời cho “${keyword}”.`);
            }
            default:
                return await moderate(command, args, message, api, sender, prefix);
        }
    } catch {
        return command ? sender.sendPlainText('Bot chưa xử lý được lệnh này. Bạn thử lại sau nhé.') : null;
    }
}
