import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { isOwnerPrivateChat } from '../auth';
import { activeBlockedWords, handleGroupManagement } from './group-management';
import { chatMember, isAdministrator } from './group-utilities';
import { linkedGroup, type ManagedGroup } from './linked-group';

const PROMPT_LIFETIME = 15 * 60;
const PAGE_SIZE = 6;
const OWNER_MEMBER = 'Anh gửi @username, ID hoặc tên em đã nhận diện trong nhóm nhé.';

const prompts = {
    tukhoa: [
        'Thêm từ khóa',
        'Anh gửi cụm từ thôi nha. Ví dụ: xin ipa\nAi nhắn “chị ơi, cho em xin file IPA với” thì em mở kho ngay trong nhóm, yo~',
    ],
    xoatukhoa: ['Xóa từ khóa', 'Anh gửi từ khóa cần gỡ, em sẽ thôi trả lời câu đó nha.'],
    khoatu: ['Thêm từ cấm', 'Anh đưa em một từ hoặc cụm từ cần chặn nha. Ví dụ: mời vay nhanh'],
    datnoiquy: ['Sửa nội quy', 'Anh gửi nguyên văn nội quy mới, tối đa 1.500 ký tự. Em cất cho nhóm nha.'],
    datchao: [
        'Sửa lời chào',
        'Anh gửi lời chào mới. Chỗ nào có {ten} và {nhom}, em sẽ điền tên thành viên và tên nhóm nha.',
    ],
    ketnoinhom: ['Đổi nhóm', 'Anh gửi ID Telegram của nhóm, bắt đầu bằng dấu trừ nha. Gõ /getid trong nhóm để lấy ID.'],
    tinlink: ['Tin cậy tên miền', 'Anh gửi tên miền được đăng thẳng, như example.com nha.'],
    bolink: ['Gỡ tên miền', 'Anh gửi tên miền cần đưa về hàng duyệt, như example.com nha.'],
    kiemtra: ['Xem thành viên', OWNER_MEMBER],
    ban: ['Đá đít', `Anh chọn người cần đá đít khỏi nhóm. ${OWNER_MEMBER}`],
    unban: ['Gỡ ban', `Anh chọn người được quay lại nhé. ${OWNER_MEMBER}`],
    kick: ['Mời ra khỏi nhóm', `Anh chọn người cần mời ra ngoài một lát nha. ${OWNER_MEMBER}`],
    mute: ['Bịt miệng', 'Anh gửi thành viên và số phút nghỉ uống nước, ngăn bằng dấu | nha. Ví dụ: @username | 10'],
    unmute: ['Mở quyền nhắn', `Ai uống nước xong rồi nè? ${OWNER_MEMBER}`],
    canhcao: [
        'Cảnh cáo',
        'Anh gửi @username, ID hoặc tên thành viên. Nếu muốn ghi lý do, thêm dấu | rồi nhập lý do nha.',
    ],
    settag: ['Gắn tag', 'Anh gửi thành viên và tag, ngăn bằng dấu | nha. Ví dụ: @username | Reviewer'],
    xoatag: ['Gỡ tag', `Anh chọn người cần gỡ tag nha. ${OWNER_MEMBER}`],
    xoa: ['Xóa tin nhắn', 'Anh dán link hoặc ID tin nhắn trong nhóm đang chọn, em dọn giúp nha.'],
    video: ['Đăng video', 'Anh trả lời tin này bằng video hoặc tệp video. Em sẽ gửi video đó vào nhóm đang chọn nha.'],
} as const;
type Prompt = keyof typeof prompts;

const sections = {
    keywords: ['💬 Từ khóa', 'Anh nhập cụm từ hay dùng trong nhóm, em tự lo phần trả lời, ne~'],
    blocked: ['🚫 Từ cấm', 'Anh muốn thêm từ mới hay cho một từ ra khỏi danh sách cấm nè?'],
    rules: ['📜 Nội quy', 'Anh xem lại nội quy hay gửi bản mới cho em cất nè?'],
    welcome: ['🌸 Lời chào', 'Em chuẩn bị lễ đón thành viên mới đây. Anh muốn em nói gì nào?'],
    links: ['🔗 Link chờ duyệt', 'Anh xem hàng chờ giúp em nhé. Tên miền đã tin cậy sẽ được đăng thẳng, yo~'],
    people: ['👥 Thành viên', 'Anh chọn việc cần làm nha. Em xử lý đúng người rồi báo lại.'],
    messages: ['🎬 Tin nhắn & video', 'Anh đưa em tin cần dọn hoặc video cần đem sang nhóm, ne~'],
    settings: ['⚙️ Cài đặt nhóm', 'Anh đổi nhóm hoặc bật, tắt bộ lọc, từ khóa và lời chào ở đây nha.'],
} as const;
type Section = keyof typeof sections;

function isPrompt(action: string): action is Prompt {
    return Object.hasOwn(prompts, action);
}

function isSection(action: string): action is Section {
    return Object.hasOwn(sections, action);
}

function promptText(action: Prompt, groupId: number): string {
    const [title, instructions] = prompts[action];
    return `✍️ ${title}\n\n${instructions}\n\nNhóm đang chọn · ${groupId}`;
}

function button(group: ManagedGroup, action: string, text: string): Telegram.InlineKeyboardButton {
    return { text, callback_data: `gp:${group.id}:${action}` };
}

function panelRows(group: ManagedGroup, section?: Section): Telegram.InlineKeyboardButton[][] {
    const act = (action: string, text: string) => button(group, action, text);
    const input = (action: Prompt) => act(action, prompts[action][0]);
    const menu = (name: Section) => act(name, sections[name][0]);
    if (!section) {
        return [
            [menu('keywords'), menu('blocked')],
            [menu('rules'), menu('welcome')],
            [menu('links'), menu('people')],
            [menu('messages'), menu('settings')],
        ];
    }
    const rows: Record<Section, Telegram.InlineKeyboardButton[][]> = {
        keywords: [[input('tukhoa'), input('xoatukhoa')]],
        blocked: [[input('khoatu'), act('words:0', '✂️ Gỡ từ cấm')]],
        rules: [[act('noiquy', 'Xem nội quy'), input('datnoiquy')]],
        welcome: [[input('datchao'), act('silent', 'Tắt lời chào')]],
        links: [
            [act('duyetlink', 'Xem hàng chờ')],
            [input('tinlink'), input('bolink')],
            [act('domains', 'Tên miền đã tin')],
        ],
        people: [
            [input('kiemtra'), input('canhcao')],
            [input('settag'), input('xoatag')],
            [input('mute'), input('unmute')],
            [input('ban'), input('unban')],
            [input('kick')],
        ],
        messages: [[input('xoa'), input('video')], [act('nhatky', 'Xem nhật ký')]],
        settings: [
            [act('on', 'Bật quản lý'), act('off', 'Tắt quản lý')],
            [input('ketnoinhom'), act('status', 'Xem nhóm đã nối')],
        ],
    };
    return [...rows[section], [act('home', '‹ Quản trị nhóm')]];
}

async function wordId(word: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(word));
    return Array.from(new Uint8Array(digest, 0, 12), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function handleGroupPanel(update: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    if (!ENV.DATABASE?.list) return null;
    const message = update.message;
    const reply = message?.reply_to_message;
    if (
        message &&
        reply?.from?.id === context.SHARE_CONTEXT.botId &&
        reply.text &&
        isOwnerPrivateChat(message.chat, message.from)
    ) {
        const id = /\nNhóm đang chọn · (-[1-9]\d{0,15})$/.exec(reply.text)?.[1];
        if (id) {
            const groupId = Number(id);
            const action = (Object.keys(prompts) as Prompt[]).find(key => reply.text === promptText(key, groupId));
            if (action && !message.text?.trimStart().startsWith('/')) {
                const sender = context.senderForMessage(message);
                if (message.date - reply.date > PROMPT_LIFETIME) {
                    return sender.sendPlainText(
                        'Ui, ô nhập này để lâu quá rồi. Anh bấm lại nút trong bảng cho em nha.',
                    );
                }
                if (action !== 'video' && !message.text?.trim()) {
                    return sender.sendPlainText('Anh trả lời ô đó bằng chữ giúp em nha, ne~');
                }
                return handleGroupManagement(update, context, {
                    command: action,
                    args: message.text?.trim() ?? '',
                    groupId,
                });
            }
        }
    }

    const query = update.callback_query;
    const target = query?.message;
    const data = query?.data ?? '';
    if (!query || !data.startsWith('gp:')) return null;
    const api = context.api;
    const answer = (text?: string) =>
        api.answerCallbackQuery({
            callback_query_id: query.id,
            text,
            show_alert: !!text,
        });
    if (!target || !isOwnerPrivateChat(target.chat, query.from)) {
        return answer('Bảng này dành cho chủ bot trong chat riêng nha.');
    }
    const [scope, action, value] = data.slice(3).split(':');
    try {
        const group = await linkedGroup();
        const open = scope === 'home' && !action;
        if (!open && scope !== String(group.id)) {
            return answer('Anh đã đổi nhóm rồi. Mở lại bảng quản trị để em đưa đúng nhóm nha.');
        }
        await answer().catch(() => undefined);
        const chatId = target.chat.id;
        const edit = (text: string, keyboard: Telegram.InlineKeyboardButton[][]) =>
            api.editMessageText({
                chat_id: chatId,
                message_id: target.message_id,
                text,
                reply_markup: { inline_keyboard: keyboard },
            });
        const section = isSection(action) ? action : undefined;
        if (open || action === 'home' || section) {
            const [title, intro] = section
                ? sections[section]
                : ['🛡 Bảng quản trị nhóm', 'Anh chọn một ô đi, em phụ anh trông nhóm, ne~'];
            const text = `${title}\n\n🔗 ${group.title} · ${group.id}\n${intro}`;
            const rows = panelRows(group, section);
            return open
                ? api.sendMessage({ chat_id: chatId, text, reply_markup: { inline_keyboard: rows } })
                : edit(text, rows);
        }
        if (isPrompt(action)) {
            return api.sendMessage({
                chat_id: chatId,
                text: promptText(action, group.id),
                reply_markup: { force_reply: true, input_field_placeholder: 'Trả lời em ở đây nha…' },
            });
        }
        const request = (command: string, args = '') =>
            handleGroupManagement(
                {
                    update_id: update.update_id,
                    message: {
                        chat: target.chat,
                        from: query.from,
                        message_id: target.message_id,
                        date: Math.floor(Date.now() / 1000),
                    },
                },
                context,
                { command, args, groupId: group.id },
            );
        if (action === 'words' || action === 'remove') {
            if (!isAdministrator((await chatMember(api, group.id, query.from.id))?.status)) {
                return context
                    .senderForCallback(query)
                    .sendPlainText('Em chưa thấy quyền quản trị của anh trong nhóm này. Anh kiểm tra lại giúp em nha.');
            }
            let words = await activeBlockedWords(group.id);
            const pageFromButton = /^\d{1,8}$/.test(value ?? '') ? Number(value) : 0;
            let page = pageFromButton;
            let confirmation: Response | null = null;
            if (action === 'remove') {
                const ids = await Promise.all(words.map(wordId));
                const index = ids.indexOf(value);
                if (index >= 0) {
                    page = Math.floor(index / PAGE_SIZE);
                    confirmation = await request('mokoatu', words[index]);
                    words = await activeBlockedWords(group.id);
                }
            }
            const pages = Math.max(1, Math.ceil(words.length / PAGE_SIZE));
            page = Math.min(page, pages - 1);
            const visible = words.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
            const rows = await Promise.all(
                visible.map(async word => [button(group, `remove:${await wordId(word)}`, `Gỡ · ${word}`)]),
            );
            const arrows = [];
            if (page > 0) arrows.push(button(group, `words:${page - 1}`, '‹ Trước'));
            if (page + 1 < pages) arrows.push(button(group, `words:${page + 1}`, 'Sau ›'));
            if (arrows.length) rows.push(arrows);
            rows.push([button(group, 'blocked', '‹ Từ cấm'), button(group, 'home', 'Quản trị nhóm')]);
            const refreshed = await edit(
                visible.length
                    ? `✂️ Gỡ từ cấm · Trang ${page + 1}/${pages}\nAnh chạm từ nào, em gỡ từ đó khỏi bộ lọc của ${group.title} nha.`
                    : '🌱 Danh sách từ cấm trống rồi. Anh có thể thêm từ mới ở ô Từ cấm nha.',
                rows,
            ).catch(() => null);
            return confirmation ?? refreshed ?? new Response(null);
        }
        switch (action) {
            case 'on':
                return request('quanlynhom', 'bat');
            case 'off':
                return request('quanlynhom', 'tat');
            case 'status':
                return request('ketnoinhom');
            case 'silent':
                return request('datchao', 'tat');
            case 'domains':
                return request('tinlink');
            case 'noiquy':
            case 'duyetlink':
            case 'nhatky':
                return request(action);
            default:
                return new Response(null);
        }
    } catch {
        return context.senderForCallback(query).sendPlainText('Ui, em mở ô này chưa được. Anh thử lại giúp em nha.');
    }
}
