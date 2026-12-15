import type * as Telegram from 'telegram-bot-api-types';
import type { UpdateHandler } from './types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { configureTelegram, Update2MessageHandler } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat } from '../auth';
import { WorkerContext, type BotUpdateServices, type WaitUntil } from '../context';
import { handleIpaLibrary } from '../ipa-library';
import { GroupMention } from './group';
import { handleGroupManagement } from './group-management';
import { handleGroupPanel } from './group-panel';
import { handleLinkReview } from './group-safety';
import {
    AccessFilter,
    CallbackQueryHandler,
    ChatHandler,
    CommandHandler,
    EnvChecker,
    MessageFilter,
    OldMessageFilter,
    SaveLastMessage,
    ServiceMessageFilter,
} from './handlers';
import { handleToolkit } from './toolkit';
import { handleTikTok } from './tiktok';

// 消息处理中间件
const SHARE_HANDLER: UpdateHandler[] = [
    { handle: handleGroupPanel },
    // Group management handles opt-in welcome events and commands even when group AI is restricted.
    { handle: handleGroupManagement },
    { handle: handleLinkReview },
    {
        async handle(update) {
            return update.edited_message ? new Response(null) : null;
        },
    },
    // 服务消息(入群/退群/置顶等)不是用户输入,最先忽略,避免被白名单等中间件误回复
    new ServiceMessageFilter(),
    // 检查环境是否准备好: DATABASE
    new EnvChecker(),
    { handle: handleIpaLibrary },
    { handle: handleTikTok },
    {
        async handle({ message }) {
            const text = (message?.text ?? message?.caption ?? '').trimStart();
            return message && isGroupChat(message.chat.type) && !text.startsWith('/') ? new Response(null) : null;
        },
    },
    // 过滤非白名单用户, 提前过滤减少KV消耗
    new AccessFilter(),
    { handle: handleToolkit },
    // InlineKeyboard 回调(/models 切换模型等),必须在消息转换之前接管
    new CallbackQueryHandler(),
    // 消息处理
    new Update2MessageHandler([
        // 过滤不支持的消息(抛出异常结束消息处理)
        new MessageFilter(),
        // 处理群消息，判断是否需要响应此条消息
        new GroupMention(),
        // 忽略旧消息
        new OldMessageFilter(),
        // DEBUG: 保存最后一条消息,按照需求自行调整此中间件位置
        new SaveLastMessage(),
        // 处理命令消息
        new CommandHandler(),
        // 与llm聊天
        new ChatHandler(),
    ]),
];

export async function handleUpdate(
    token: string,
    update: Telegram.Update,
    waitUntil?: WaitUntil,
    services?: BotUpdateServices,
): Promise<Response | null> {
    // 载入全局配置并把宿主环境注入传输层框架
    await ENV.loadConfig();
    configureTelegram({
        apiDomain: ENV.CONFIG.settings.telegramApiDomain,
        defaultParseMode: ENV.CONFIG.settings.defaultParseMode,
        renderMessage: ENV.CUSTOM_MESSAGE_RENDER,
    });
    const context = WorkerContext.from(token, update, waitUntil, services);

    for (const handler of SHARE_HANDLER) {
        try {
            const result = await handler.handle(update, context);
            if (result) {
                return result;
            }
        } catch (e) {
            return new Response(
                JSON.stringify({
                    message: (e as Error).message,
                    stack: (e as Error).stack,
                }),
                { status: 500 },
            );
        }
    }
    return null;
}
