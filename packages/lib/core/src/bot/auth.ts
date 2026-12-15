import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';

export const TELEGRAM_AUTH_CHECKER = {
    default(chatType: string): string[] | null {
        if (isGroupChat(chatType)) {
            return ['administrator', 'creator'];
        }
        return null;
    },
    shareModeGroup(chatType: string): string[] | null {
        if (isGroupChat(chatType)) {
            // 每个人在群里有上下文的时候，不限制
            if (!ENV.CONFIG.settings.groupChatBotShareMode) {
                return null;
            }
            return ['administrator', 'creator'];
        }
        return null;
    },
};

export function isGroupChat(type: string): boolean {
    return type === 'group' || type === 'supergroup';
}

export function isOwnerGroupMessage(message?: Telegram.Message): message is Telegram.Message {
    return (
        !!message?.from &&
        !message.from.is_bot &&
        !message.sender_chat &&
        isGroupChat(message.chat.type) &&
        String(message.from.id) === ENV.ADMIN_ID
    );
}

export function isOwnerPrivateChat(chat: Telegram.Chat, user?: Telegram.User): boolean {
    return chat.type === 'private' && !!user && !user.is_bot && chat.id === user.id && String(user.id) === ENV.ADMIN_ID;
}
