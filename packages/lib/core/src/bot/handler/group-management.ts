import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import type { MessageSender, TelegramBotAPI } from '@chatgpt-telegram-workers/telegram';
import { isOwnerGroupMessage, isOwnerPrivateChat } from '../auth';
import { groupMemberProfile, normalizeMemberName, type GroupMemberDirectory } from '../group-member-directory';
import { groupSafetyCommand, inspectGroupMessage } from './group-safety';
import {
    chatMember,
    isAdministrator,
    logModeration,
    normalizeKeyword,
    telegramOK,
    userName,
    type ModerationEntry,
} from './group-utilities';
import { SHARE_DO_CHUA_ID, SHARE_DO_CHUA_RULES } from './share-do-chua-rules';
import {
    connectGroup,
    GROUP_CONNECTION_COMMAND,
    groupMessageId,
    linkedGroup,
    managedGroup,
    type ManagedGroup,
} from './linked-group';

export const GROUP_COMMAND_DESCRIPTIONS = {
    xoa: 'Xóa tin nhắn trong nhóm',
    settag: 'Gắn tag cho thành viên thường',
    video: 'Gửi lại video được trả lời vào nhóm',
    kiemtra: 'Xem vai trò, tag và số cảnh cáo của thành viên',
    kick: 'Mời thành viên ra khỏi nhóm',
    khoatu: 'Chặn từ khóa trong nhóm',
    noiquy: 'Xem nội quy nhóm',
    quanlynhom: 'Bật hoặc tắt quản lý nhóm',
    datnoiquy: 'Đặt nội quy nhóm',
    datchao: 'Đặt lời chào thành viên mới',
    tukhoa: 'Thêm câu trả lời theo từ khóa',
    xoatukhoa: 'Xóa câu trả lời theo từ khóa',
    canhcao: 'Cảnh cáo thành viên',
    mute: 'Hạn chế quyền nhắn của thành viên',
    unmute: 'Mở lại quyền nhắn của thành viên',
    ban: 'Cấm thành viên khỏi nhóm',
    unban: 'Gỡ cấm thành viên',
    nhatky: 'Xem các thao tác quản trị gần đây',
    mokoatu: 'Gỡ từ khóa bị chặn',
    tucam: 'Xem các từ khóa đang bị chặn',
    xoatag: 'Gỡ tag của thành viên thường',
    duyetlink: 'Xem hàng chờ duyệt link',
    tinlink: 'Xem hoặc thêm tên miền tin cậy',
    bolink: 'Gỡ tên miền khỏi danh sách tin cậy',
};
const restrictionCommands = new Set(['ban', 'unban', 'mute', 'unmute', 'kick']);
const tagCommands = new Set(['settag', 'xoatag']);
const deleteCommands = new Set(['xoa', 'khoatu', 'mokoatu']);
const keywordCache = new Map<string, { expiresAt: number; keys: string[] }>();

export const GROUP_MEMBER_HELP = [
    '📦 /ipa — Mở danh sách, bấm file để nhận ngay trong nhóm.',
    '🔎 /timipa <tên hoặc phiên bản> — Tìm trong kho.',
    '📌 /noiquy — Xem nội quy. /getid — Xem ID Telegram.',
].join('\n');

function groupManagementHelp(remote: boolean): string {
    return [
        '/noiquy — Xem nội quy',
        '',
        'Dành cho quản trị viên',
        remote
            ? 'Chọn thành viên bằng tên đã nhận diện, @username hoặc ID.'
            : 'Chọn thành viên bằng tên đã nhận diện, @username, ID hoặc trả lời tin nhắn của họ.',
        '/kiemtra — Xem vai trò, tag và cảnh cáo của thành viên.',
        remote
            ? '/settag <thành viên> | <tag> và /xoatag <thành viên> — Đặt hoặc gỡ tag.'
            : '/settag <tên tag> hoặc /xoatag — Đặt hoặc gỡ tag.',
        ...(remote
            ? [
                  '/xoa <link hoặc ID tin nhắn> — Xóa tin nhắn trong nhóm.',
                  '/video — Trả lời video đã gửi vào chat riêng để đăng vào nhóm.',
              ]
            : ['/xoa — Xóa tin nhắn. /video — Gửi lại video trong nhóm.']),
        '/kick — Mời thành viên ra khỏi nhóm, có thể tham gia lại.',
        '/quanlynhom bat — Bật lọc và lời chào tự động',
        '/datnoiquy <nội dung> — Đặt nội quy',
        '/datchao <lời chào> — Có thể dùng {ten}, {nhom}. Gửi /datchao tat để tắt.',
        '/tukhoa <từ khóa> | <câu trả lời> — Đặt câu trả lời tự động',
        '/xoatukhoa <từ khóa> — Xóa câu trả lời tự động',
        '/khoatu <từ khóa> và /mokoatu <từ khóa> — Quản lý từ bị chặn',
        '/tucam — Xem từ đang bị chặn',
        '/duyetlink — Xem link chờ duyệt. /tinlink và /bolink — Quản lý tên miền tin cậy.',
        remote
            ? '/canhcao <thành viên> | [lý do] — Cảnh cáo thành viên.'
            : '/canhcao [lý do] — Trả lời tin nhắn của thành viên để cảnh cáo.',
        remote
            ? '/mute <thành viên> | [phút] và /unmute <thành viên> — Hạn chế hoặc mở lại quyền nhắn.'
            : '/mute [số phút] và /unmute — Trả lời tin nhắn để hạn chế hoặc mở lại quyền nhắn.',
        '/ban Tuan · /ban @username · /ban 123456789 — Cấm thành viên.',
        '/unban <ID> — Gỡ cấm. Lệnh có tham số dùng dạng /mute Tuan | 10 hoặc /settag Tuan | Review.',
        '/nhatky — Xem thao tác quản trị trong 7 ngày gần nhất',
        '/quanlynhom tat — Tắt lọc và lời chào tự động',
    ].join('\n');
}

const RULES_SAMPLE =
    '📌 Nội quy tham khảo\n\n1. Tôn trọng thành viên.\n2. Ghi rõ tên, phiên bản và nguồn khi chia sẻ file.\n3. Tránh spam và quảng cáo khi chưa được phép.';

const groupWelcome = '🌸 Ơ, {ten} đến {nhom} rồi. Vào ngồi chơi với tụi mình… youkoso!\nGõ /noiquy trước khi tám nhé.';
const shareDoChuaWelcome = [
    '🌸 Chào {ten}, kéo ghế vào {nhom} ngồi với tụi mình… youkoso!',
    '📦 Muốn lấy IPA thì gọi em bằng /ipa. Biết tên app rồi thì /timipa cho lẹ, kho hơi nhiều đồ đó!',
    '📜 Em để nội quy ngay tin nhắn tiếp theo. Đọc một xíu rồi cả nhà tám tiếp nha 🫶',
].join('\n\n');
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

function memberMatches(user: Telegram.User, value: string, byUsername: boolean): boolean {
    const member = groupMemberProfile(user);
    return (byUsername ? [member.username] : [member.firstName, member.fullName, member.username]).includes(value);
}

function moderationTarget(action: string, input: string, message: Telegram.Message, chatId: number) {
    const reply = message.reply_to_message;
    const user = reply && !reply.sender_chat && reply.chat.id === chatId ? reply.from : undefined;
    const takesOptions = action === 'mute' || action === 'canhcao' || action === 'settag';
    if (user && (!input || takesOptions)) {
        return { id: user.id, user, args: input };
    }
    const text = message.text ?? message.caption ?? '';
    const entities = message.text !== undefined ? message.entities : message.caption_entities;
    const start = /^\s*\/[a-z]+(?:@[a-z0-9_]+)?\s+/i.exec(text)?.[0].length;
    const mention = input && entities?.find(entity => entity.type === 'text_mention' && entity.offset === start);
    if (mention && mention.type === 'text_mention' && mention.user) {
        return {
            id: mention.user.id,
            user: mention.user,
            args: input
                .slice(mention.length)
                .replace(/^\s*\|/, '')
                .trim(),
        };
    }
    const separator = input.indexOf('|');
    const [selector, args] =
        separator === -1 ? [input, ''] : [input.slice(0, separator).trim(), input.slice(separator + 1).trim()];
    const explicit = /^(@[\w]{1,32}|[1-9]\d{0,15})(?:\s+([\s\S]+))?$/.exec(selector);
    const label = explicit?.[1] ?? selector;
    const options = args || explicit?.[2] || '';
    if (explicit && !label.startsWith('@')) {
        return { id: Number(label), args: options };
    }
    const byUsername = label.startsWith('@');
    if (byUsername && !/^@[\w]{1,32}$/.test(label)) {
        return { args: options };
    }
    const alias = normalizeMemberName(byUsername ? label.slice(1) : label);
    if (user && alias && memberMatches(user, alias, byUsername)) {
        return { id: user.id, user, args: options };
    }
    return { alias, byUsername, args: options };
}

async function resolveModerationTarget(
    action: string,
    input: string,
    message: Telegram.Message,
    chatId: number,
    api: TelegramBotAPI,
    directory?: GroupMemberDirectory,
) {
    const target = moderationTarget(action, input, message, chatId);
    if (target.id && Number.isSafeInteger(target.id)) {
        const member = await chatMember(api, chatId, target.id);
        return { id: target.id, user: member?.user ?? target.user, member, args: target.args };
    }
    if (!target.alias) {
        return {
            error: `Dùng /${action} <tên, @username hoặc ID>${message.chat.type === 'private' ? ' của thành viên trong nhóm đã kết nối.' : ', hoặc trả lời tin nhắn của người đó rồi gửi lệnh.'}`,
        };
    }
    const { alias, byUsername = false } = target;
    const candidates = (await directory?.find(chatId, alias, byUsername)) ?? [];
    const matches =
        candidates.length < 9
            ? (
                  await Promise.all(
                      candidates.map(async id => ({
                          id,
                          member: await chatMember(api, chatId, id),
                      })),
                  )
              ).filter(
                  ({ member }) =>
                      member?.user &&
                      memberMatches(member.user, alias, byUsername) &&
                      (action === 'unban'
                          ? member.status === 'kicked'
                          : member.status !== 'left' && member.status !== 'kicked' && member.is_member !== false),
              )
            : [];
    if (matches.length === 1) {
        const { id, member } = matches[0];
        return { id, user: member?.user, member, args: target.args };
    }
    return {
        error:
            candidates.length >= 9 || matches.length > 1
                ? `Có nhiều thành viên trùng tên. Dùng /${action} @username hoặc ID để chọn đúng người.`
                : `Chưa nhận diện được thành viên này trong nhóm. Dùng /${action} <ID>${message.chat.type === 'private' ? '.' : ' hoặc trả lời tin nhắn của họ.'}`,
    };
}

async function runMessageAction(
    command: 'xoa' | 'video',
    args: string,
    message: Telegram.Message,
    group: ManagedGroup,
    sender: MessageSender,
    prefix: string,
): Promise<Response> {
    const remote = message.chat.type === 'private';
    const reply = message.reply_to_message;
    const target = reply?.chat.id === message.chat.id ? reply : undefined;
    if (command === 'xoa') {
        const id = remote ? groupMessageId(args, group) : target?.message_id;
        if (!id) {
            return sender.sendPlainText(
                remote
                    ? 'Dùng /xoa <link tin nhắn hoặc ID tin nhắn> của nhóm đang kết nối.'
                    : 'Trả lời tin nhắn cần xóa rồi gửi /xoa.',
            );
        }
        const result = await sender.api.deleteMessage({ chat_id: group.id, message_id: id });
        if (!(await telegramOK(result))) {
            return sender.sendPlainText('Telegram chưa xóa được tin nhắn. Hãy kiểm tra quyền Xóa tin nhắn của bot.');
        }
        await logModeration(prefix, command, id, message);
        return remote || isOwnerGroupMessage(message) ? sender.sendPlainText('🧹 Em dọn tin nhắn đó rồi nha~') : result;
    }
    if (!target) {
        return sender.sendPlainText(
            remote
                ? 'Chuyển video vào chat riêng, rồi trả lời video bằng /video để gửi vào nhóm đang kết nối.'
                : 'Trả lời một video trong nhóm rồi gửi /video.',
        );
    }
    if (target.has_protected_content) {
        return sender.sendPlainText('Tin nhắn này có chế độ bảo vệ nội dung.');
    }
    if (!target.video && !target.video_note && !target.document?.mime_type?.startsWith('video/')) {
        return sender.sendPlainText('Trả lời một video hoặc tệp video trong nhóm rồi gửi /video.');
    }
    if (args.length > 1024 || (args && target.video_note)) {
        return sender.sendPlainText(
            'Chú thích video tối đa 1.024 ký tự. Với video tròn, gửi /video để giữ nguyên định dạng.',
        );
    }
    const result = await sender.api.copyMessage({
        chat_id: group.id,
        from_chat_id: message.chat.id,
        message_id: target.message_id,
        message_thread_id: message.message_thread_id,
        ...(args ? { caption: args } : {}),
    });
    return (await telegramOK(result))
        ? remote
            ? sender.sendPlainText(`📹 Em đã gửi video vào ${group.title}, yo~`)
            : result
        : sender.sendPlainText('Telegram chưa gửi lại được video. Hãy kiểm tra quyền gửi media của bot.');
}

async function moderate(
    action: string,
    input: string,
    message: Telegram.Message,
    group: ManagedGroup,
    api: TelegramBotAPI,
    sender: MessageSender,
    prefix: string,
    botId: number,
    directory?: GroupMemberDirectory,
): Promise<Response> {
    const resolved = await resolveModerationTarget(action, input, message, group.id, api, directory);
    if ('error' in resolved && resolved.error) {
        return sender.sendPlainText(resolved.error);
    }
    const { id: targetId, user: target, member, args = '' } = resolved;
    if (!targetId || (action !== 'kiemtra' && (targetId === botId || targetId === message.from?.id))) {
        return sender.sendPlainText('Hãy chọn một thành viên khác trong nhóm.');
    }
    const chatId = group.id;
    const params = { chat_id: chatId, user_id: targetId };
    const status = member?.status;
    if (!status) {
        return sender.sendPlainText('Bot chưa xác minh được thành viên. Hãy kiểm tra quyền quản trị của bot.');
    }
    const name = target && target.id === targetId ? userName(target) : `ID ${targetId}`;
    const warningPrefix = `${prefix}warn:${targetId}:`;
    if (action === 'kiemtra') {
        const labels: Record<string, string> = {
            creator: 'Chủ nhóm',
            administrator: 'Quản trị viên',
            member: 'Thành viên',
            restricted: 'Đang bị giới hạn',
            left: 'Đã rời nhóm',
            kicked: 'Đang bị cấm',
        };
        const warnings = (await matchingKeys(warningPrefix)).length;
        return sender.sendPlainText(
            `👤 ${name}\nID Telegram · ${targetId}\nVai trò · ${labels[status] ?? status}${target?.is_bot ? ' · Bot' : ''}\nTag · ${member?.tag || 'Chưa đặt'}\nCảnh cáo · ${warnings}`,
        );
    }
    if (isAdministrator(status)) {
        return sender.sendPlainText('Lệnh này chỉ áp dụng cho thành viên thường.');
    }
    if (action === 'canhcao') {
        const source = message.chat.type === 'private' ? `private:${message.chat.id}:` : '';
        const key = `${warningPrefix}${source}${message.message_id}`;
        await ENV.DATABASE.put(key, '1');
        const history = await matchingKeys(warningPrefix);
        const count = new Set([...history.map(entry => entry.name), key]).size;
        const reason = args ? `\nLý do: ${args.slice(0, 500)}` : '';
        await logModeration(prefix, action, targetId, message);
        return sender.sendPlainText(
            `⚠️ ${name} ơi, em ghi cảnh cáo lần ${count} rồi nha. Lần sau để em gọi tên trong lời chào thôi, ne~${reason}`,
        );
    }
    let response: Response;
    let confirmation: string;
    if (tagCommands.has(action)) {
        const tag = action === 'xoatag' ? '' : args;
        if (
            action === 'settag' &&
            (!tag ||
                Array.from(tag).length > 16 ||
                /[\n\r\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u20E3]/u.test(tag))
        ) {
            return sender.sendPlainText(
                'Trả lời thành viên rồi gửi /settag <tên tag>. Tag tối đa 16 ký tự, dùng chữ hoặc số.',
            );
        }
        if (status !== 'member' && status !== 'restricted') {
            return sender.sendPlainText('Chỉ có thể gắn tag cho người đang là thành viên nhóm.');
        }
        response = await api.setChatMemberTag({ ...params, tag });
        confirmation = tag ? `🏷️ Em gắn tag “${tag}” cho ${name} rồi, yatta!` : `🏷️ Em gỡ tag của ${name} rồi, yo~`;
    } else if (action === 'kick') {
        if (group.type !== 'supergroup') {
            return sender.sendPlainText('Telegram chỉ hỗ trợ /kick theo cách này trong supergroup.');
        }
        if (status !== 'member' && status !== 'restricted') {
            return sender.sendPlainText('Người này hiện chưa là thành viên nhóm. Dùng /unban để gỡ cấm.');
        }
        response = await api.unbanChatMember({ ...params, only_if_banned: false });
        confirmation = `🚪 Em đã mời ${name} ra ngoài hóng gió nha~ Vẫn có thể vào lại bằng link mời.`;
    } else if (action === 'ban') {
        response = await api.banChatMember(params);
        confirmation = `🚪 Cạch! Em đá đít ${name} ra khỏi nhóm rồi, yo~\nAdmin muốn mở cửa lại thì dùng /unban ${targetId}.`;
    } else if (action === 'unban') {
        if (status !== 'kicked') {
            return sender.sendPlainText('Thành viên này hiện không bị cấm.');
        }
        response = await api.unbanChatMember({ ...params, only_if_banned: true });
        confirmation = `🔓 Cạch, em mở cửa rồi. ${name} vào nhóm lại được, yo~`;
    } else {
        if (group.type !== 'supergroup') {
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
        confirmation = mute
            ? `🤫 Suỵt~ Em bịt miệng ${name} ${minutes} phút. Cho cái miệng đi uống trà sữa, nhớ dặn ít đá, ne~ 🧋`
            : `🧋 Hết giờ trà sữa rồi. ${name} nhắn lại được, yo~`;
    }
    const result = await telegramOK(response);
    if (result) {
        await logModeration(prefix, action, targetId, message);
    }
    return sender.sendPlainText(
        result
            ? confirmation
            : tagCommands.has(action)
              ? 'Telegram chưa cho đổi tag. Hãy cấp quyền Quản lý tag thành viên cho bot.'
              : 'Telegram từ chối thao tác. Hãy kiểm tra quyền quản trị của bot.',
    );
}

export async function handleGroupManagement(update: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    const message = update.message ?? update.edited_message;
    if (!message || !ENV.DATABASE?.list) {
        return null;
    }
    const text = (message.text || message.caption || '').trim();
    const match = /^\/([a-z]+)(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i.exec(text);
    const command = match?.[1]?.toLowerCase() || '';
    const args = match?.[3]?.trim() || '';
    const localGroup = managedGroup(message.chat);
    const remote = !localGroup;
    if (
        remote &&
        (!update.message ||
            !isOwnerPrivateChat(message.chat, message.from) ||
            (command !== GROUP_CONNECTION_COMMAND && !Object.hasOwn(GROUP_COMMAND_DESCRIPTIONS, command)))
    ) {
        return null;
    }
    const directory = context.groupMemberDirectory;
    if (localGroup && directory) {
        const reply = message.reply_to_message;
        const users = [
            message.sender_chat ? undefined : message.from,
            reply && !reply.sender_chat && reply.chat.id === message.chat.id ? reply.from : undefined,
            ...(message.new_chat_members ?? []),
        ].filter((user): user is Telegram.User => !!user && !user.is_bot);
        if (users.length) {
            await directory
                .remember(message.chat.id, users.map(groupMemberProfile), message.date)
                .catch(() => undefined);
        }
    }
    if (!message.new_chat_members?.length && !text && !message.photo && !message.caption) {
        return null;
    }
    const sender = context.senderForMessage(message);
    const api = sender.api;
    try {
        if (remote && match?.[2]) {
            const { result } = await api.getMeWithReturns();
            if (result?.username?.toLowerCase() !== match[2].toLowerCase()) return null;
        }
        if (remote && command === GROUP_CONNECTION_COMMAND) {
            return await connectGroup(args, message, context);
        }
        const group = localGroup ?? (await linkedGroup());
        const remoteRole = remote && message.from ? await chatMember(api, group.id, message.from.id) : undefined;
        if (remote && !isAdministrator(remoteRole?.status)) {
            return sender.sendPlainText(
                `Em chưa xác nhận được quyền admin của anh trong ${group.title}. Dùng /ketnoinhom để xem nhóm đang chọn.`,
            );
        }
        const prefix = `group:management:${group.id}:`;
        const showRulesOnJoin = group.id === SHARE_DO_CHUA_ID;
        const rulesKey = `${prefix}${showRulesOnJoin ? 'rules:ipa-free' : 'rules'}`;
        const welcomeKey = `${prefix}${showRulesOnJoin ? 'welcome:anime' : 'welcome'}`;
        const setting = await ENV.DATABASE.get(`${prefix}enabled`);
        const enabled = setting === '1';
        const safetyEnabled = showRulesOnJoin && setting !== '0' && !!context.groupSafetyStore;
        if (!remote && safetyEnabled && text) {
            const blockedPrefix = `${prefix}blocked:`;
            const blockedWords = (await keywordKeys(blockedPrefix)).map(key => key.slice(blockedPrefix.length));
            const moderated = await inspectGroupMessage(message, context, blockedWords, prefix);
            if (moderated) return moderated;
        }
        if (update.edited_message || (text.startsWith('/') && !Object.hasOwn(GROUP_COMMAND_DESCRIPTIONS, command))) {
            return null;
        }
        if (!remote && match?.[2]) {
            const bot = await api.getMeWithReturns();
            if (bot.result?.username?.toLowerCase() !== match[2].toLowerCase()) {
                return null;
            }
        }
        const welcomeEnabled = enabled || (showRulesOnJoin && setting !== '0');
        if (message.new_chat_members?.length) {
            const names = message.new_chat_members.filter(user => !user.is_bot).map(userName);
            if (!welcomeEnabled || !names.length) {
                return null;
            }
            const template =
                (await ENV.DATABASE.get(welcomeKey)) ?? (showRulesOnJoin ? shareDoChuaWelcome : groupWelcome);
            if (!template) {
                return null;
            }
            const title = ('title' in message.chat && message.chat.title) || 'nhóm';
            const welcome = String(template).replace(/\{ten\}|\{nhom\}/g, token =>
                token === '{ten}' ? names.join(', ') : title,
            );
            if (!showRulesOnJoin) {
                return sender.sendPlainText(welcome);
            }
            const destination = { chat_id: message.chat.id, message_thread_id: message.message_thread_id };
            const greeting = await sender.sendRawMessage({ ...destination, text: welcome });
            if (!(await telegramOK(greeting))) {
                return greeting;
            }
            const rules = (await ENV.DATABASE.get(rulesKey)) || SHARE_DO_CHUA_RULES;
            return sender.sendRawMessage({ ...destination, text: rules });
        }
        if (!enabled && !command) {
            return null;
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
                    safetyEnabled ? [] : keywordKeys(blockedPrefix),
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
                        if (await telegramOK(removed)) {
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
            return null;
        }
        if (command === 'noiquy') {
            const rules = await ENV.DATABASE.get(rulesKey);
            return sender.sendPlainText(
                rules ||
                    (showRulesOnJoin
                        ? SHARE_DO_CHUA_RULES
                        : `${RULES_SAMPLE}${enabled ? '' : '\n\nQuản trị viên có thể /datnoiquy để đặt nội quy riêng và /quanlynhom bat để bật tính năng trong nhóm.'}`),
            );
        }
        if (command === 'quanlynhom' && !args) {
            const remoteHelp = remote
                ? [
                      `🛡 Đang quản trị ${group.title} · ${group.id}`,
                      '/ketnoinhom <ID nhóm> — Đổi nhóm đang quản trị.',
                      '',
                  ].join('\n')
                : '';
            return sender.sendPlainText(
                `${remoteHelp}${groupManagementHelp(remote)}\n\nLọc tự động đang ${enabled || safetyEnabled ? 'bật' : 'tắt'}. Trả lời theo từ khóa đang ${enabled ? 'bật' : 'tắt'}. Lời chào tự động đang ${welcomeEnabled ? 'bật' : 'tắt'}.`,
            );
        }
        const caller = message.from;
        if (!caller || caller.is_bot || message.sender_chat) {
            return sender.sendPlainText('Lệnh này dành cho quản trị viên gửi bằng tài khoản cá nhân.');
        }
        const role = remoteRole ?? (await chatMember(api, group.id, caller.id));
        if (!isAdministrator(role?.status)) {
            return sender.sendPlainText('Lệnh này dành cho quản trị viên.');
        }
        if (restrictionCommands.has(command) && role?.status !== 'creator' && !role?.can_restrict_members) {
            return sender.sendPlainText('Lệnh này cần quyền hạn chế thành viên.');
        }
        if (deleteCommands.has(command) && role?.status !== 'creator' && !role?.can_delete_messages) {
            return sender.sendPlainText('Lệnh này cần quyền xóa tin nhắn.');
        }
        if (
            tagCommands.has(command) &&
            role?.status !== 'creator' &&
            !(role?.can_manage_tags ?? role?.can_pin_messages)
        ) {
            return sender.sendPlainText('Lệnh này cần quyền Quản lý tag thành viên.');
        }
        switch (command) {
            case 'duyetlink':
            case 'tinlink':
            case 'bolink':
                return await groupSafetyCommand(command, args, message, group.id, context);
            case 'xoa':
            case 'video':
                return await runMessageAction(command, args, message, group, sender, prefix);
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
                    tu_cam_ban: 'Ban vì vượt lượt vi phạm từ cấm',
                    xoa: 'Xóa tin nhắn',
                    settag: 'Gắn tag',
                    xoatag: 'Gỡ tag',
                    kick: 'Mời ra khỏi nhóm',
                };
                const lines = entries.map(
                    entry =>
                        `${new Date(entry.date * 1000).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })} · ${labels[entry.action] ?? entry.action} · ${entry.action === 'xoa' ? 'Tin nhắn' : 'ID'} ${entry.target}${entry.action === 'loc_tu' || entry.action === 'tu_cam_ban' ? '' : ` · bởi ${entry.actor}`}`,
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
                if (safetyEnabled) {
                    const custom = words.length
                        ? `Từ riêng của nhóm\n• ${words.join('\n• ')}`
                        : 'Dùng /khoatu để thêm từ riêng của nhóm.';
                    return sender.sendPlainText(
                        `🛡 Bộ lọc chửi thề và xúc phạm đang bật. Lần vi phạm thứ 4 sẽ bị ban.\n\n${custom}`,
                    );
                }
                return sender.sendPlainText(
                    words.length
                        ? `Từ đang bị chặn\n• ${words.join('\n• ')}`
                        : 'Nhóm chưa chặn từ nào. Quản trị viên có thể thử với một cụm cụ thể như /khoatu mời vay nhanh.',
                );
            }
            case 'khoatu':
            case 'mokoatu': {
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
                return sender.sendPlainText(
                    command === 'khoatu'
                        ? `Đã thêm “${word}” vào từ cấm.${enabled ? '' : ' Gõ /quanlynhom bat để bật lọc trong nhóm.'}`
                        : `Đã gỡ chặn “${word}”.`,
                );
            }
            case 'quanlynhom':
                if (args === 'bat') {
                    await ENV.DATABASE.put(`${prefix}enabled`, '1');
                    return sender.sendPlainText(
                        `Đã bật quản lý nhóm, gồm lọc và lời chào tự động.\n\n${groupManagementHelp(remote)}`,
                    );
                }
                if (args === 'tat') {
                    if (showRulesOnJoin) {
                        await ENV.DATABASE.put(`${prefix}enabled`, '0');
                    } else {
                        await ENV.DATABASE.delete(`${prefix}enabled`);
                    }
                    return sender.sendPlainText('Đã tắt lọc và lời chào tự động.');
                }
                return sender.sendPlainText('Dùng /quanlynhom bat hoặc /quanlynhom tat.');
            case 'datnoiquy':
            case 'datchao': {
                if (!args || args.length > 1500) {
                    return sender.sendPlainText(`Dùng /${command} <nội dung tối đa 1500 ký tự>.`);
                }
                const rules = command === 'datnoiquy';
                await ENV.DATABASE.put(rules ? rulesKey : welcomeKey, !rules && args === 'tat' ? '' : args);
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
                    return sender.sendPlainText(
                        `Đã lưu câu trả lời cho “${keyword}”.${enabled ? '' : ' Gõ /quanlynhom bat để bật trả lời theo từ khóa.'}`,
                    );
                }
                await ENV.DATABASE.delete(key);
                keywordCache.delete(keywordPrefix);
                return sender.sendPlainText(`Đã xóa câu trả lời cho “${keyword}”.`);
            }
            default:
                return await moderate(
                    command,
                    args,
                    message,
                    group,
                    api,
                    sender,
                    prefix,
                    context.SHARE_CONTEXT.botId,
                    directory,
                );
        }
    } catch {
        return command ? sender.sendPlainText('Em chưa xử lý được lệnh này. Anh thử lại sau nhé.') : null;
    }
}
