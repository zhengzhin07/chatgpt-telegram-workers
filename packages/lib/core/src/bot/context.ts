import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { createTelegramBotAPI, MessageSender, type TelegramBotAPI } from '@chatgpt-telegram-workers/telegram';
import { isOwnerGroupMessage, isOwnerPrivateChat } from './auth';
import type { GroupMemberDirectory } from './group-member-directory';
import type { GroupSafetyStore } from './group-safety-store';

export type WaitUntil = (task: Promise<unknown>) => void;
export interface GroupReplyDeletion {
    chatId: number;
    messageId: number;
    apiDomain: string;
    deleteAt: number;
}
export type ScheduleGroupReplyDeletion = (deletion: GroupReplyDeletion) => Promise<void>;
export interface TikTokDownloadJob {
    source: string;
    videoId: string;
    caption: string;
    chatId: number;
    messageId: number;
    threadId?: number;
    apiDomain: string;
    group: boolean;
    replaceInput: boolean;
}
export interface BotUpdateServices {
    scheduleGroupReplyDeletion?: ScheduleGroupReplyDeletion;
    groupMemberDirectory?: GroupMemberDirectory;
    groupSafetyStore?: GroupSafetyStore;
    scheduleTikTokDownload?: (job: TikTokDownloadJob) => Promise<void>;
}
const GROUP_MESSAGE_LIFETIME_MS = 15_000;
const OWNER_COMMAND = /^\/[a-z0-9_]{1,32}(?:@([a-z0-9_]{1,32}))?(?=\s|$)/i;

export function isBareOwnerGroupCommand(message: Telegram.Message): boolean {
    const command = OWNER_COMMAND.exec(message.text?.trimStart() ?? '');
    return isOwnerGroupMessage(message) && !!command && !command[1];
}

async function deleteGroupReply(api: TelegramBotAPI, chatId: number, messageId: number, delay: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, delay));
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

    constructor(
        SHARE_CONTEXT: ShareContext,
        api = createTelegramBotAPI(SHARE_CONTEXT.botToken),
        private readonly createGroupReplyApi?: (delay: number) => TelegramBotAPI,
        readonly groupMemberDirectory?: GroupMemberDirectory,
        private readonly deleteOwnerInput?: () => Promise<boolean>,
        readonly groupSafetyStore?: GroupSafetyStore,
        readonly scheduleTikTokDownload?: BotUpdateServices['scheduleTikTokDownload'],
    ) {
        this.SHARE_CONTEXT = SHARE_CONTEXT;
        this.api = api;
    }

    static from(
        token: string,
        update: Telegram.Update,
        waitUntil?: WaitUntil,
        services?: BotUpdateServices,
    ): WorkerContext {
        const context = new UpdateContext(update);
        const SHARE_CONTEXT = new ShareContext(token, context);
        if (context.chatType !== 'group' && context.chatType !== 'supergroup') {
            const origin = update.message ?? update.callback_query?.message;
            const actor = update.message?.from ?? update.callback_query?.from;
            const owner = origin && isOwnerPrivateChat(origin.chat, actor);
            return new WorkerContext(
                SHARE_CONTEXT,
                undefined,
                undefined,
                owner ? services?.groupMemberDirectory : undefined,
                undefined,
                owner ? services?.groupSafetyStore : undefined,
                services?.scheduleTikTokDownload,
            );
        }
        const apiDomain = ENV.CONFIG.settings.telegramApiDomain;
        const scheduleDeletion = services?.scheduleGroupReplyDeletion;
        const ownerMessage = isOwnerGroupMessage(update.message) ? update.message : undefined;
        const command = OWNER_COMMAND.exec(ownerMessage?.text?.trimStart() ?? '');
        const directApi = createTelegramBotAPI(token, apiDomain);
        let deleted: Promise<boolean> | undefined;
        const deleteOwnerInput =
            ownerMessage &&
            (() =>
                (deleted ??= (async () => {
                    try {
                        const result = await directApi.deleteMessage({
                            chat_id: ownerMessage.chat.id,
                            message_id: ownerMessage.message_id,
                        });
                        return result.ok && ((await result.json()) as { ok?: boolean }).ok === true;
                    } catch {
                        return false;
                    }
                })()));
        const beforeReply: Parameters<typeof createTelegramBotAPI>[3] =
            ownerMessage && command && deleteOwnerInput
                ? async destination => {
                      if (destination.chat_id !== ownerMessage.chat.id) return;
                      const addressedBot = command[1]?.toLowerCase();
                      if (addressedBot && !SHARE_CONTEXT.botName) {
                          SHARE_CONTEXT.botName =
                              (await directApi.getMeWithReturns().catch(() => null))?.result?.username ?? null;
                      }
                      if (
                          (addressedBot && addressedBot !== SHARE_CONTEXT.botName?.toLowerCase()) ||
                          !(await deleteOwnerInput())
                      )
                          return;
                      const reply = destination.reply_parameters;
                      if (
                          reply?.message_id === ownerMessage.message_id &&
                          (reply.chat_id === undefined || reply.chat_id === ownerMessage.chat.id)
                      ) {
                          delete destination.reply_parameters;
                      }
                      destination.message_thread_id ??= ownerMessage.message_thread_id;
                  }
                : undefined;
        const createApi = (delay: number): TelegramBotAPI => {
            const api = createTelegramBotAPI(
                token,
                apiDomain,
                waitUntil &&
                    ((chatId, messageId) => {
                        if (chatId !== context.chatID) {
                            return;
                        }
                        const task =
                            delay > GROUP_MESSAGE_LIFETIME_MS && scheduleDeletion
                                ? scheduleDeletion({
                                      chatId,
                                      messageId,
                                      apiDomain: api.baseURL,
                                      deleteAt: Date.now() + delay,
                                  }).catch(() => console.warn('Unable to schedule Telegram group reply deletion'))
                                : deleteGroupReply(api, chatId, messageId, delay);
                        waitUntil(task);
                    }),
                beforeReply,
            );
            return api;
        };
        return new WorkerContext(
            SHARE_CONTEXT,
            createApi(GROUP_MESSAGE_LIFETIME_MS),
            createApi,
            services?.groupMemberDirectory,
            deleteOwnerInput,
            services?.groupSafetyStore,
            services?.scheduleTikTokDownload,
        );
    }

    async removeOwnerGroupInput(): Promise<void> {
        await this.deleteOwnerInput?.();
    }

    apiWithGroupReplyLifetime(delay: number): TelegramBotAPI {
        return this.createGroupReplyApi?.(delay) ?? this.api;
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
        const message = update.message ?? update.edited_message;
        if (message) {
            this.fromUserID = message.from?.id;
            this.chatID = message.chat.id;
            this.chatType = message.chat.type;
            this.isForum = message.chat.is_forum;
            this.isTopicMessage = message.is_topic_message;
            this.messageThreadID = message.message_thread_id;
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
