import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { createTelegramBotAPI, MessageSender, type TelegramBotAPI } from '@chatgpt-telegram-workers/telegram';

export type WaitUntil = (task: Promise<unknown>) => void;
const GROUP_MESSAGE_LIFETIME_MS = 15_000;

async function deleteGroupReply(api: TelegramBotAPI, chatId: number, messageId: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, GROUP_MESSAGE_LIFETIME_MS));
    try {
        const response = await api.deleteMessage({ chat_id: chatId, message_id: messageId });
        if (!response.ok) {
            const error = (await response.json().catch(() => null)) as { description?: string } | null;
            if (error?.description !== 'Bad Request: message to delete not found') {
                console.warn('Telegram could not delete a temporary bot message', response.status);
            }
        }
    } catch {
        console.warn('Telegram could not delete a temporary bot message');
    }
}

/**
 * 每个 Telegram update 的会话上下文。只承载 KV key 与 bot 标识,
 * 配置为全局唯一(ENV.CONFIG),不再有 per-chat 配置。
 */
export class ShareContext {
    botId: number;
    botToken: string;
    botName: string | null = null;

    // KV 保存的键
    chatHistoryKey: string;
    lastMessageKey: string;
    groupAdminsKey?: string;

    constructor(token: string, update: UpdateContext) {
        const botId = Number.parseInt(token.split(':')[0]);
        // 默认拒绝:未配置 TELEGRAM_TOKEN 时也不接受任意路径 token
        if (!ENV.TELEGRAM_TOKEN || token !== ENV.TELEGRAM_TOKEN) {
            throw new Error('Token not allowed');
        }

        this.botToken = token;
        this.botId = botId;
        const id = update.chatID;
        if (id === undefined || id === null) {
            throw new Error('Chat id not found');
        }

        let historyKey = `history:${id}`;
        if (botId) {
            historyKey += `:${botId}`;
        }
        // 群组未开启共享模式时,每人独立上下文
        switch (update.chatType) {
            case 'group':
            case 'supergroup':
                if (!ENV.CONFIG.settings.groupChatBotShareMode && update.fromUserID) {
                    historyKey += `:${update.fromUserID}`;
                }
                this.groupAdminsKey = `group_admin:${id}`;
                break;
            default:
                break;
        }

        // 话题模式
        if (update.isForum && update.isTopicMessage && update.messageThreadID) {
            historyKey += `:${update.messageThreadID}`;
        }

        this.chatHistoryKey = historyKey;
        this.lastMessageKey = `last_message_id:${historyKey}`;
    }
}

export class WorkerContext {
    SHARE_CONTEXT: ShareContext;
    readonly api: TelegramBotAPI;

    constructor(SHARE_CONTEXT: ShareContext, api = createTelegramBotAPI(SHARE_CONTEXT.botToken)) {
        this.SHARE_CONTEXT = SHARE_CONTEXT;
        this.api = api;
    }

    static from(token: string, update: Telegram.Update, waitUntil?: WaitUntil): WorkerContext {
        const context = new UpdateContext(update);
        const SHARE_CONTEXT = new ShareContext(token, context);
        if (!waitUntil || (context.chatType !== 'group' && context.chatType !== 'supergroup')) {
            return new WorkerContext(SHARE_CONTEXT);
        }
        const api = createTelegramBotAPI(token, undefined, (chatId, messageId) => {
            if (chatId === context.chatID) {
                waitUntil(deleteGroupReply(api, chatId, messageId));
            }
        });
        return new WorkerContext(SHARE_CONTEXT, api);
    }

    senderForMessage(message: Telegram.Message): MessageSender {
        return MessageSender.fromMessage(this.SHARE_CONTEXT.botToken, message, this.api);
    }

    senderForCallback(query: Telegram.CallbackQuery): MessageSender {
        return MessageSender.fromCallbackQuery(this.SHARE_CONTEXT.botToken, query, this.api);
    }

    senderForUpdate(update: Telegram.Update): MessageSender {
        return MessageSender.fromUpdate(this.SHARE_CONTEXT.botToken, update, this.api);
    }
}

class UpdateContext {
    fromUserID?: number;
    chatID?: number;
    chatType?: string;

    isForum?: boolean;
    isTopicMessage?: boolean;
    messageThreadID?: number;

    constructor(update: Telegram.Update) {
        if (update.message) {
            this.fromUserID = update.message.from?.id;
            this.chatID = update.message.chat.id;
            this.chatType = update.message.chat.type;
            this.isForum = update.message.chat.is_forum;
            this.isTopicMessage = update.message.is_topic_message;
            this.messageThreadID = update.message.message_thread_id;
        } else if (update.callback_query) {
            this.fromUserID = update.callback_query.from.id;
            this.chatID = update.callback_query.message?.chat.id;
            this.chatType = update.callback_query.message?.chat.type;
            this.isForum = update.callback_query.message?.chat.is_forum;
        } else {
            console.error('Unknown update type');
        }
    }
}
