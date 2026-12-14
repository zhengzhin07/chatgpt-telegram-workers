import type * as Telegram from 'telegram-bot-api-types';
import type { MessageSender } from '@chatgpt-telegram-workers/telegram';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { isGroupChat } from '../auth';

const AFK_SECONDS = 24 * 60 * 60;

interface AfkStatus {
    id: number;
    name: string;
    username?: string;
    reason: string;
    since: number;
}

function afkPrefix(context: WorkerContext, message: Telegram.Message): string {
    return `toolkit:afk:${context.SHARE_CONTEXT.botId}:${message.chat.id}:`;
}

async function readStatus(key: string): Promise<AfkStatus | null> {
    const value = await ENV.DATABASE.get(key);
    return value ? (JSON.parse(value) as AfkStatus) : null;
}

async function clearStatus(prefix: string, status: AfkStatus) {
    await ENV.DATABASE.delete(`${prefix}id:${status.id}`);
    if (status.username) {
        await ENV.DATABASE.delete(`${prefix}name:${status.username}`);
    }
}

export async function setAfk(
    sender: MessageSender,
    context: WorkerContext,
    message: Telegram.Message,
    reason: string | null,
) {
    const actor = message.from;
    if (!actor || actor.is_bot || message.sender_chat || !isGroupChat(message.chat.type)) {
        return sender.sendPlainText('Dùng /afk và /online trong nhóm bằng tài khoản của bạn nhé.');
    }
    const prefix = afkPrefix(context, message);
    const previous = await readStatus(`${prefix}id:${actor.id}`);
    if (previous) {
        await clearStatus(prefix, previous);
    }
    if (reason === null) {
        return sender.sendPlainText(
            previous ? 'Mừng bạn quay lại! Mình đã tắt báo bận rồi.' : 'Bạn đang ở trạng thái online.',
        );
    }
    const status: AfkStatus = {
        id: actor.id,
        name: actor.first_name,
        username: actor.username?.toLowerCase(),
        reason: Array.from(reason).slice(0, 160).join(''),
        since: Date.now(),
    };
    const options = { expirationTtl: AFK_SECONDS };
    await ENV.DATABASE.put(`${prefix}id:${actor.id}`, JSON.stringify(status), options);
    if (status.username) {
        await ENV.DATABASE.put(`${prefix}name:${status.username}`, String(actor.id), options);
    }
    return sender.sendPlainText('🌙 Mình đã bật báo bận cho bạn trong nhóm này. Gửi tin nhắn hoặc /online để tắt.');
}

export async function reportAfk(sender: MessageSender, context: WorkerContext, message: Telegram.Message) {
    const actor = message.from;
    if (!actor || actor.is_bot || message.sender_chat || !isGroupChat(message.chat.type) || !message.text) {
        return;
    }
    const prefix = afkPrefix(context, message);
    const previous = await readStatus(`${prefix}id:${actor.id}`);
    if (previous) {
        await clearStatus(prefix, previous);
        await sender.sendPlainText('👋 Mừng bạn quay lại! Mình đã tắt báo bận cho bạn.');
    }
    const target = message.reply_to_message?.from ?? message.entities?.find(item => item.type === 'text_mention')?.user;
    const mention = message.entities?.find(item => item.type === 'mention');
    const name = mention ? message.text.slice(mention.offset + 1, mention.offset + mention.length).toLowerCase() : '';
    const id = target?.id ?? (name ? await ENV.DATABASE.get(`${prefix}name:${name}`) : null);
    if (!id || Number(id) === actor.id) {
        return;
    }
    const status = await readStatus(`${prefix}id:${id}`);
    if (status && (target || status.username === name)) {
        const minutes = Math.max(1, Math.floor((Date.now() - status.since) / 60_000));
        const reason = status.reason ? `\nLý do: ${status.reason}` : '';
        await sender.sendPlainText(`🌙 ${status.name} đang bận khoảng ${minutes} phút.${reason}`);
    }
}
