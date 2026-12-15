import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import type { TelegramBotAPI } from '@chatgpt-telegram-workers/telegram';

export function normalizeKeyword(text: string): string {
    return text
        .normalize('NFC')
        .toLocaleLowerCase('vi')
        .replace(/[^\p{L}\p{M}\p{N}_]+/gu, ' ')
        .trim();
}

interface GroupMember {
    status?: string;
    user?: Telegram.User;
    is_member?: boolean;
    tag?: string;
    can_restrict_members?: boolean;
    can_delete_messages?: boolean;
    can_pin_messages?: boolean;
    can_manage_tags?: boolean;
}

export async function chatMember(
    api: TelegramBotAPI,
    chatId: number,
    userId: number,
): Promise<GroupMember | undefined> {
    const response = await api.getChatMember({ chat_id: chatId, user_id: userId });
    if (!response.ok) {
        return undefined;
    }
    const data = (await response.json()) as { ok?: boolean; result?: GroupMember };
    return data.ok ? data.result : undefined;
}

export async function telegramOK(response: Response): Promise<boolean> {
    if (!response.ok) {
        return false;
    }
    const data = (await response
        .clone()
        .json()
        .catch(() => null)) as { ok?: boolean } | null;
    return data?.ok === true;
}

export function isAdministrator(status: string | undefined): boolean {
    return status === 'administrator' || status === 'creator';
}

export function userName(user: Telegram.User): string {
    return [user.first_name, user.last_name].filter(Boolean).join(' ');
}

export interface ModerationEntry {
    action: string;
    actor: number;
    target: number;
    date: number;
}

export async function logModeration(prefix: string, action: string, target: number, message: Telegram.Message) {
    const actor = message.from?.id;
    if (actor) {
        const entry: ModerationEntry = { action, target, actor, date: message.date };
        const source = message.chat.type === 'private' ? `private:${message.chat.id}:` : '';
        const key = `${prefix}log:${String(message.date).padStart(12, '0')}:${source}${message.message_id}`;
        await ENV.DATABASE.put(key, '1', { metadata: entry, expirationTtl: 7 * 24 * 60 * 60 }).catch(() => undefined);
    }
}
