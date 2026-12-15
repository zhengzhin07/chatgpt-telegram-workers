import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import type { MessageSender, TelegramBotAPI } from '@chatgpt-telegram-workers/telegram';
import { isOwnerGroupMessage, isOwnerPrivateChat } from '../auth';
import { GROUP_PANEL_BUTTON } from '../group-panel-button';
import { groupMemberProfile, normalizeMemberName, type GroupMemberDirectory } from '../group-member-directory';
import { openIpaLibrary } from '../ipa-library';
import { DEFAULT_BLOCKED_WORDS, groupSafetyCommand, inspectGroupMessage } from './group-safety';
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
import { automaticKeywordResponse, KEYWORD_IPA, KEYWORD_RULES } from './keyword-response';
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
    tukhoa: 'Thêm từ khóa, bot tự chọn cách trả lời',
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
        '/tukhoa xin ipa — Mở kho khi có người nhắn “xin ipa”. Có thể thêm | <câu trả lời riêng>.',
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

async function wordsIn(prefix: string): Promise<string[]> {
    return (await keywordKeys(prefix)).map(key => key.slice(prefix.length));
}

export async function activeBlockedWords(groupId: number): Promise<string[]> {
    const prefix = `group:management:${groupId}:`;
    const custom = await wordsIn(`${prefix}blocked:`);
    if (groupId !== SHARE_DO_CHUA_ID) return custom.sort();
    const exceptions = new Set(await wordsIn(`${prefix}allowed-word:`));
    return [...new Set([...custom, ...DEFAULT_BLOCKED_WORDS])]
        .filter(word => !exceptions.has(word))
        .sort((a, b) => a.localeCompare(b, 'vi'));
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
    upload = false,
): Promise<Response> {
    const remote = message.chat.type === 'private';
    const reply = message.reply_to_message;
    const target = upload ? message : reply?.chat.id === message.chat.id ? reply : undefined;
    if (command === 'xoa') {
        const id = remote ? groupMessageId(args, group) : target?.message_id;
        if (!id) {
            return sender.sendPlainText(
                remote
                    ? 'Anh gửi link hoặc ID tin nhắn trong nhóm đang chọn nha. Nếu dùng lệnh thì nhập /xoa kèm link hoặc ID.'
                    : 'Anh trả lời đúng tin cần dọn rồi gửi /xoa, em dọn cho nha.',
            );
        }
        const result = await sender.api.deleteMessage({ chat_id: group.id, message_id: id });
        if (!(await telegramOK(result))) {
            return sender.sendPlainText(
                'Ui, em chưa dọn được tin đó. Anh xem em còn quyền Xóa tin nhắn trong nhóm không nha.',
            );
        }
        await logModeration(prefix, command, id, message);
        return remote || isOwnerGroupMessage(message) ? sender.sendPlainText('🧹 Em dọn tin nhắn đó rồi nha~') : result;
    }
    if (!target) {
        return sender.sendPlainText(
            remote
                ? 'Chuyển video vào chat riêng, rồi trả lời video bằng /video để gửi vào nhóm đang kết nối.'
                : 'Anh trả lời video trong nhóm bằng /video, em gửi lại cho nha.',
        );
    }
    if (target.has_protected_content) {
        return sender.sendPlainText('Video này đang được bảo vệ nên em không chuyển tiếp được, ne~');
    }
    if (!target.video && !target.video_note && !target.document?.mime_type?.startsWith('video/')) {
        return sender.sendPlainText('Em cần một video hoặc tệp video nha. Anh gửi lại đúng tệp giúp em, ne~');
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
        : sender.sendPlainText('Ui, em chưa gửi được video. Anh kiểm tra quyền gửi phương tiện của em trong nhóm nha.');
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
        return sender.sendPlainText('Anh chọn một thành viên khác giúp em nha.');
    }
    const chatId = group.id;
    const params = { chat_id: chatId, user_id: targetId };
    const status = member?.status;
    if (!status) {
        return sender.sendPlainText(
            'Em chưa tìm thấy người này trong nhóm. Anh kiểm tra ID và quyền quản trị của em giúp nha.',
        );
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
        return sender.sendPlainText('Người này đang là admin. Em chỉ dùng thao tác đó với thành viên thường thôi nha.');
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
            return sender.sendPlainText('Người ấy cần vào nhóm trước thì em mới gắn tag được nha.');
        }
        response = await api.setChatMemberTag({ ...params, tag });
        confirmation = tag ? `🏷️ Em gắn tag “${tag}” cho ${name} rồi, yatta!` : `🏷️ Em gỡ tag của ${name} rồi, yo~`;
    } else if (action === 'kick') {
        if (group.type !== 'supergroup') {
            return sender.sendPlainText('Ô mời ra ngoài chỉ dùng được trong siêu nhóm Telegram nha.');
        }
        if (status !== 'member' && status !== 'restricted') {
            return sender.sendPlainText('Người này đang ở ngoài nhóm rồi. Nếu đang bị cấm, anh dùng ô Gỡ ban nha.');
        }
        response = await api.unbanChatMember({ ...params, only_if_banned: false });
        confirmation = `🚪 Em đã mời ${name} ra ngoài hóng gió nha~ Vẫn có thể vào lại bằng link mời.`;
    } else if (action === 'ban') {
        response = await api.banChatMember(params);
        confirmation = `🚪 Cạch! Em đá đít ${name} ra khỏi nhóm rồi, yo~\nAdmin muốn mở cửa lại thì dùng /unban ${targetId}.`;
    } else if (action === 'unban') {
        if (status !== 'kicked') {
            return sender.sendPlainText('Cửa vẫn mở mà. Người này hiện không bị cấm đâu, ne~');
        }
        response = await api.unbanChatMember({ ...params, only_if_banned: true });
        confirmation = `🔓 Cạch, em mở cửa rồi. ${name} vào nhóm lại được, yo~`;
    } else {
        if (group.type !== 'supergroup') {
            return sender.sendPlainText('Em chỉ bịt miệng được thành viên trong siêu nhóm Telegram thôi nha.');
        }
        const mute = action === 'mute';
        const minutes = args ? Number(args) : 10;
        if (mute && (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080)) {
            return sender.sendPlainText('Anh chọn từ 1 đến 10.080 phút nha. Bỏ trống thì em cho nghỉ 10 phút, ne~');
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
              ? 'Em chưa đổi được tag. Anh kiểm tra quyền Quản lý tag thành viên của em nha.'
              : 'Telegram chưa cho em làm việc này. Anh kiểm tra quyền quản trị của em trong nhóm giúp nha.',
    );
}

interface PanelAction {
    command: string;
    args: string;
    groupId: number;
}

export async function handleGroupManagement(
    update: Telegram.Update,
    context: WorkerContext,
    panel?: PanelAction,
): Promise<Response | null> {
    const message = update.message ?? update.edited_message;
    if (!message || !ENV.DATABASE?.list) {
        return null;
    }
    const text = (message.text || message.caption || '').trim();
    const match = /^\/([a-z]+)(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i.exec(text);
    const command = panel?.command ?? (match?.[1]?.toLowerCase() || '');
    const args = panel?.args ?? (match?.[3]?.trim() || '');
    const localGroup = managedGroup(message.chat);
    const remote = !localGroup;
    if (panel && (!remote || !isOwnerPrivateChat(message.chat, message.from))) return null;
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
    if (!panel && !message.new_chat_members?.length && !text && !message.photo && !message.caption) {
        return null;
    }
    const sender = context.senderForMessage(message);
    const api = sender.api;
    try {
        if (remote && match?.[2]) {
            const { result } = await api.getMeWithReturns();
            if (result?.username?.toLowerCase() !== match[2].toLowerCase()) return null;
        }
        const group = localGroup ?? (await linkedGroup());
        if (panel && group.id !== panel.groupId) {
            return sender.sendPlainText('Anh đã đổi nhóm rồi. Mở lại bảng quản trị để em thao tác đúng nhóm nha.');
        }
        if (remote && command === GROUP_CONNECTION_COMMAND) {
            return await connectGroup(args, message, context);
        }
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
        const keywordSetting = `${prefix}keywords-enabled`;
        const setting = await ENV.DATABASE.get(`${prefix}enabled`);
        const enabled = setting === '1';
        const rulesText = async (): Promise<string> =>
            (await ENV.DATABASE.get(rulesKey)) ||
            (showRulesOnJoin
                ? SHARE_DO_CHUA_RULES
                : `${RULES_SAMPLE}${enabled ? '' : '\n\nQuản trị viên có thể /datnoiquy để đặt nội quy riêng và /quanlynhom bat để bật tính năng trong nhóm.'}`);
        const safetyEnabled = showRulesOnJoin && setting !== '0' && !!context.groupSafetyStore;
        if (!remote && safetyEnabled && text) {
            const [blockedWords, exceptions] = await Promise.all([
                wordsIn(`${prefix}blocked:`),
                wordsIn(`${prefix}allowed-word:`),
            ]);
            const moderated = await inspectGroupMessage(message, context, blockedWords, prefix, new Set(exceptions));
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
            return sender.sendRawMessage({ ...destination, text: await rulesText() });
        }
        const keywordsEnabled =
            enabled ||
            (setting !== '0' &&
                (!command || command === 'quanlynhom' || command === 'tukhoa') &&
                (await ENV.DATABASE.get(keywordSetting)) === '1');
        if (!command) {
            if (!keywordsEnabled || message.from?.is_bot || message.sender_chat) {
                return null;
            }
            const normal = ` ${normalizeKeyword(text)} `;
            if (text) {
                const blockedPrefix = `${prefix}blocked:`;
                const keywordPrefix = `${prefix}keyword:`;
                const [blockedWords, replyWords] = await Promise.all([
                    enabled && !safetyEnabled ? keywordKeys(blockedPrefix) : [],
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
                if (reply === KEYWORD_IPA) {
                    return (
                        (await openIpaLibrary(message, context)) ??
                        sender.sendPlainText('Kho IPA chưa mở cho nhóm này. Anh nhờ admin kiểm tra giúp em nha.')
                    );
                }
                if (reply === KEYWORD_RULES) {
                    return sender.sendPlainText(await rulesText());
                }
                if (reply) {
                    return sender.sendPlainText(reply);
                }
            }
            return null;
        }
        if (command === 'noiquy') {
            return sender.sendPlainText(await rulesText());
        }
        if (command === 'quanlynhom' && !args) {
            const remoteHelp = remote
                ? [
                      `🛡 Đang quản trị ${group.title} · ${group.id}`,
                      '/ketnoinhom <ID nhóm> — Đổi nhóm đang quản trị.',
                      '',
                  ].join('\n')
                : '';
            const status = `Lọc tự động đang ${enabled || safetyEnabled ? 'bật' : 'tắt'}. Trả lời theo từ khóa đang ${keywordsEnabled ? 'bật' : 'tắt'}. Lời chào tự động đang ${welcomeEnabled ? 'bật' : 'tắt'}.`;
            if (remote) {
                return sender.sendRawMessage({
                    chat_id: message.chat.id,
                    text: `${remoteHelp}\n${status}\n\nAnh chạm ô bên dưới, em mở bảng cho anh nha, ne~`,
                    reply_markup: { inline_keyboard: [[GROUP_PANEL_BUTTON]] },
                });
            }
            return sender.sendPlainText(`${groupManagementHelp(false)}\n\n${status}`);
        }
        const caller = message.from;
        if (!caller || caller.is_bot || message.sender_chat) {
            return sender.sendPlainText('Admin ơi, gửi bằng tài khoản cá nhân giúp em nha.');
        }
        const role = remoteRole ?? (await chatMember(api, group.id, caller.id));
        if (!isAdministrator(role?.status)) {
            return sender.sendPlainText('Em để thao tác này cho admin nha.');
        }
        if (restrictionCommands.has(command) && role?.status !== 'creator' && !role?.can_restrict_members) {
            return sender.sendPlainText('Anh cần quyền Hạn chế thành viên để em làm việc này nha.');
        }
        if (deleteCommands.has(command) && role?.status !== 'creator' && !role?.can_delete_messages) {
            return sender.sendPlainText('Anh cần quyền Xóa tin nhắn để em chỉnh bộ lọc hoặc dọn tin nha.');
        }
        if (
            tagCommands.has(command) &&
            role?.status !== 'creator' &&
            !(role?.can_manage_tags ?? role?.can_pin_messages)
        ) {
            return sender.sendPlainText('Anh cần quyền Quản lý tag thành viên để em gắn hoặc gỡ tag nha.');
        }
        switch (command) {
            case 'duyetlink':
            case 'tinlink':
            case 'bolink':
                return await groupSafetyCommand(command, args, message, group.id, context);
            case 'xoa':
            case 'video':
                return await runMessageAction(
                    command,
                    args,
                    message,
                    group,
                    sender,
                    prefix,
                    panel?.command === 'video',
                );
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
                        : '📋 Sổ tay quản trị của em\n\nHôm nay sổ còn trống. Khi có thao tác trong nhóm, em ghi lại ở đây nha.',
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
                const allowed = `${prefix}allowed-word:`;
                const builtIn = showRulesOnJoin && DEFAULT_BLOCKED_WORDS.has(word);
                if (builtIn) {
                    if (command === 'khoatu') await ENV.DATABASE.delete(allowed + word);
                    else await ENV.DATABASE.put(allowed + word, '1');
                    keywordCache.delete(allowed);
                } else if (command === 'khoatu') {
                    await ENV.DATABASE.put(block + word, '1');
                } else {
                    await ENV.DATABASE.delete(block + word);
                }
                keywordCache.delete(block);
                return sender.sendPlainText(
                    command === 'khoatu'
                        ? `Em cất “${word}” vào danh sách từ cấm rồi, yo~${enabled || safetyEnabled ? '' : panel ? ' Anh bấm Cài đặt nhóm → Bật quản lý để em bắt đầu lọc nha.' : ' Gõ /quanlynhom bat để bật lọc trong nhóm nha.'}`
                        : `✂️ Em gỡ “${word}” khỏi danh sách cấm rồi, ne~`,
                );
            }
            case 'quanlynhom':
                if (args === 'bat') {
                    await ENV.DATABASE.put(`${prefix}enabled`, '1');
                    return sender.sendPlainText(
                        `Em bật quản lý nhóm rồi, yatta! Bộ lọc, từ khóa và lời chào đã sẵn sàng.${panel ? '' : `\n\n${groupManagementHelp(remote)}`}`,
                    );
                }
                if (args === 'tat') {
                    await ENV.DATABASE.put(`${prefix}enabled`, '0');
                    return sender.sendPlainText('Em cho bộ lọc, từ khóa và lời chào nghỉ một lát nha, ne~');
                }
                return sender.sendPlainText('Dùng /quanlynhom bat hoặc /quanlynhom tat.');
            case 'datnoiquy':
            case 'datchao': {
                if (!args || args.length > 1500) {
                    return sender.sendPlainText(`Dùng /${command} <nội dung tối đa 1500 ký tự>.`);
                }
                const rules = command === 'datnoiquy';
                await ENV.DATABASE.put(rules ? rulesKey : welcomeKey, !rules && args === 'tat' ? '' : args);
                return sender.sendPlainText(
                    rules
                        ? '📜 Em cất bản nội quy mới cho nhóm rồi, yo~'
                        : args === 'tat'
                          ? '🌙 Em tạm cất lời chào tự động nha.'
                          : '🌸 Em thuộc lời chào mới rồi. Có người vào, em ra đón nha!',
                );
            }
            case 'tukhoa':
            case 'xoatukhoa': {
                const separator = args.indexOf('|');
                const add = command === 'tukhoa';
                const custom = add && separator !== -1;
                const phrase = (custom ? args.slice(0, separator) : args)
                    .replace(/^từ (?:khóa|khoá)\s*:\s*/i, '')
                    .trim();
                const keyword = normalizeKeyword(phrase);
                const reply = custom ? args.slice(separator + 1).trim() : '';
                if (
                    !keyword ||
                    phrase.length > 60 ||
                    (custom && (!reply || reply.length > 1500 || reply.includes('\u0000')))
                ) {
                    return sender.sendPlainText(
                        add
                            ? 'Anh chỉ cần gửi /tukhoa xin ipa, em tự chọn cách trả lời nha. Cụm từ dài tối đa 60 ký tự.'
                            : 'Anh dùng /xoatukhoa kèm từ khóa cần gỡ nha.',
                    );
                }
                const keywordPrefix = `${prefix}keyword:`;
                const key = `${keywordPrefix}${keyword}`;
                if (add) {
                    const response = custom ? reply : await automaticKeywordResponse(phrase);
                    // Enable replies independently of welcome messages and word filtering.
                    if (!keywordsEnabled && setting !== '0') await ENV.DATABASE.put(keywordSetting, '1');
                    await ENV.DATABASE.put(key, response);
                    keywordCache.delete(keywordPrefix);
                    const preview =
                        response === KEYWORD_IPA
                            ? 'Khi có người nhắn vậy, em mở kho IPA ngay trong nhóm nha.'
                            : response === KEYWORD_RULES
                              ? 'Khi có người nhắn vậy, em gửi nội quy đang dùng của nhóm nha.'
                              : `Em sẽ trả lời\n${response}`;
                    const paused =
                        setting === '0'
                            ? panel
                                ? '\nTừ khóa đang tắt. Anh bấm Cài đặt nhóm → Bật quản lý để dùng nha.'
                                : '\nTừ khóa đang tắt. Anh gõ /quanlynhom bat để dùng nha.'
                            : '';
                    return sender.sendPlainText(`💬 Em nhớ “${keyword}” rồi, yatta!\n${preview}${paused}`);
                }
                await ENV.DATABASE.delete(key);
                keywordCache.delete(keywordPrefix);
                return sender.sendPlainText(
                    `Em gỡ câu trả lời cho “${keyword}” rồi. Lần sau em sẽ không nhắc câu đó nữa, ne~`,
                );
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
