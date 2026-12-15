import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import type { MessageSender } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat } from '../auth';
import { TOOLKIT_PRIVACY_ACTION, toolkitPage } from '../toolkit/menu';

const privacy = [
    '🔒 Dữ liệu khi dùng bot',
    'Em nhận tin nhắn và thông tin cuộc chat từ Telegram để biết anh cần gì.',
    'Trong nhóm, em nhớ tên và ID của thành viên đã thấy để admin chọn đúng người.',
    'Ở nhóm Share đồ chùa, em lưu số lần vi phạm từ cấm. Link chờ admin duyệt có hạn 48 giờ.',
    'Khi nhắn với AI trong chat riêng, nội dung hội thoại được chuyển đến mô hình đã cấu hình. Dùng /new để xóa lịch sử bot lưu cho chat hiện tại.',
    'Khi admin thêm từ khóa cần AI soạn câu trả lời, em chỉ gửi cụm từ đã nhập đến mô hình một lần để soạn và lưu câu trả lời.',
    'Kho IPA lưu tên tệp và mã tệp Telegram. Nhóm có thể lưu từ cấm, nội quy và số lần cảnh cáo. Nhật ký quản trị hết hạn sau 7 ngày.',
].join('\n\n');

function sendId(sender: MessageSender, message: Telegram.Message) {
    const output = ['🪪 Em tìm thấy ID rồi nè!', `ID cuộc chat: ${message.chat.id}`];
    if (message.from && !message.sender_chat) {
        output.push(`ID của anh: ${message.from.id}`);
    }
    const target = message.reply_to_message;
    if (target) {
        if (target.sender_chat) {
            output.push(`ID kênh hoặc nhóm được trả lời: ${target.sender_chat.id}`);
        } else if (target.from) {
            output.push(`ID người được trả lời: ${target.from.id}`);
        }
        output.push(`ID tin nhắn được trả lời: ${target.message_id}`);
    }
    return sender.sendPlainText(output.join('\n'));
}

export async function handleToolkit(update: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    const query = update.callback_query;
    if (query?.data?.startsWith('toolkit:') && query.message) {
        const target = query.message;
        const sender = context.senderForCallback(query);
        if (query.data === TOOLKIT_PRIVACY_ACTION && target.chat.type !== 'private') {
            const acknowledged = await sender.api.answerCallbackQuery({
                callback_query_id: query.id,
                text: 'Mục này em để trong chat riêng nha.',
            });
            if ('reply_markup' in target && target.reply_markup) {
                const keyboard = target.reply_markup.inline_keyboard
                    .map(row =>
                        row.filter(
                            button => !('callback_data' in button && button.callback_data === TOOLKIT_PRIVACY_ACTION),
                        ),
                    )
                    .filter(row => row.length > 0);
                await sender.api
                    .editMessageReplyMarkup({
                        chat_id: target.chat.id,
                        message_id: target.message_id,
                        reply_markup: { inline_keyboard: keyboard },
                    })
                    .catch(() => undefined);
            }
            return acknowledged;
        }
        await sender.api.answerCallbackQuery({ callback_query_id: query.id }).catch(() => undefined);
        if (query.data === TOOLKIT_PRIVACY_ACTION) {
            return sender.sendPlainText(privacy);
        }
        if (query.data === 'toolkit:getid') {
            return sender.sendPlainText(
                `🪪 Em tìm thấy ID rồi nè!\nID cuộc chat: ${query.message.chat.id}\nID của anh: ${query.from.id}`,
            );
        }
        return sender.api.editMessageText({
            chat_id: query.message.chat.id,
            message_id: query.message.message_id,
            ...toolkitPage(isGroupChat(query.message.chat.type)),
        });
    }

    const message = update.message;
    const match = /^\/(getid|privacy|tienich|help|start)(?:@([a-z0-9_]+))?(?:\s+(menu))?$/i.exec(
        message?.text?.trim() || '',
    );
    if (!message || !match) {
        return null;
    }
    const command = match[1].toLowerCase();
    const group = isGroupChat(message.chat.type);
    if ((command === 'help' && !group) || (command === 'start' && (group || !match[3]))) {
        return null;
    }
    const sender = context.senderForMessage(message);
    if (match[2] && (await sender.api.getMeWithReturns()).result?.username?.toLowerCase() !== match[2].toLowerCase()) {
        return new Response(null);
    }
    switch (command) {
        case 'getid':
            return sendId(sender, message);
        case 'privacy':
            return message.chat.type === 'private' ? sender.sendPlainText(privacy) : new Response(null);
        default:
            return sender.sendRawMessage({
                chat_id: message.chat.id,
                message_thread_id: message.message_thread_id,
                ...toolkitPage(group),
            });
    }
}
