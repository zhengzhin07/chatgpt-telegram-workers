import type * as Telegram from 'telegram-bot-api-types';
import type { MessageSender } from '@chatgpt-telegram-workers/telegram';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { loadChatRoleWithContext } from '../command/auth';
import { toolkitPage } from './menu';

const NOTE_NAME = /^[a-z0-9_-]{1,32}$/i;

function notePrefix(context: WorkerContext, chatId: number): string {
    return `toolkit:note:${context.SHARE_CONTEXT.botId}:${chatId}:`;
}

export async function readNotes(sender: MessageSender, context: WorkerContext, chatId: number, args = '') {
    const prefix = notePrefix(context, chatId);
    if (args) {
        if (!NOTE_NAME.test(args)) {
            return sender.sendPlainText('Tên ghi chú dùng tối đa 32 chữ cái không dấu, chữ số, dấu - hoặc _.');
        }
        const name = args.toLowerCase();
        const saved = await ENV.DATABASE.get(prefix + name);
        return sender.sendPlainText(saved ? `📒 ${name}\n\n${saved}` : `Mình chưa tìm thấy ghi chú “${name}”.`);
    }
    const list = ENV.DATABASE.list ? await ENV.DATABASE.list({ prefix }) : null;
    if (!list) {
        return sender.sendPlainText('Gõ /ghichu kèm tên để mở một ghi chú đã lưu.');
    }
    const names = list.keys
        .map(entry => entry.name.slice(prefix.length))
        .sort()
        .slice(0, 30);
    if (!names.length) {
        return sender.sendRawMessage({ chat_id: chatId, ...toolkitPage('note_examples')! });
    }
    return sender.sendPlainText(`📒 Ghi chú\n${names.map(name => `• ${name}`).join('\n')}\n\nGõ /ghichu tên để đọc.`);
}

export async function writeNote(
    sender: MessageSender,
    context: WorkerContext,
    message: Telegram.Message,
    args: string,
    remove: boolean,
) {
    const actor = message.from;
    let mayWrite = !!actor && !actor.is_bot && !message.sender_chat && message.chat.type === 'private';
    if (actor && !actor.is_bot && !message.sender_chat && message.chat.type !== 'private') {
        const role = await loadChatRoleWithContext(message.chat.id, actor.id, context);
        mayWrite = role === 'creator' || role === 'administrator';
    }
    if (!mayWrite) {
        return sender.sendPlainText('Trong nhóm, quản trị viên dùng tài khoản cá nhân để lưu hoặc xóa ghi chú.');
    }
    const separator = args.indexOf('|');
    const name = (remove || separator === -1 ? args : args.slice(0, separator)).trim().toLowerCase();
    const value = separator === -1 ? '' : args.slice(separator + 1).trim();
    if (!NOTE_NAME.test(name) || (!remove && (!value || value.length > 2500))) {
        return sender.sendPlainText(
            remove ? 'Dùng /xoaghi tên.' : 'Dùng /luughi tên | nội dung. Nội dung tối đa 2.500 ký tự.',
        );
    }
    const key = notePrefix(context, message.chat.id) + name;
    if (remove) {
        await ENV.DATABASE.delete(key);
        return sender.sendPlainText(`Đã xóa ghi chú “${name}”.`);
    }
    await ENV.DATABASE.put(key, value);
    return sender.sendPlainText(`Mình lưu “${name}” rồi. Gõ /ghichu ${name} để xem lại.`);
}
