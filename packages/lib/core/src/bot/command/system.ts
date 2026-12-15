import type { HistoryModifierResult, Message } from '@chatgpt-telegram-workers/agent';
import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import type { CommandHandler } from './types';
import { loadChatLLM, loadImageGen } from '@chatgpt-telegram-workers/agent';
import { ENV } from '@chatgpt-telegram-workers/config';
import { createTelegramBotAPI } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat, isOwnerPrivateChat, TELEGRAM_AUTH_CHECKER } from '../auth';
import { chatWithMessage } from '../chat';
import { GROUP_PANEL_BUTTON } from '../group-panel-button';
import { agentSummary, currentProvider, providerKeyboard, providerPage } from '../handler/handlers';
import { IPA_REMOVE_BUTTON } from '../ipa-library';
import { toolkitPage } from '../toolkit/menu';
import { privateStartMessage } from './start-message';

/** 把文本中的 HTML 特殊字符转义,避免插入 <pre> 时破坏标记 */
function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class ImgCommandHandler implements CommandHandler {
    command = '/img';
    scopes = ['all_private_chats', 'all_chat_administrators'];
    handle = async (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        const sender = context.senderForMessage(message);
        const agent = loadImageGen(ENV.CONFIG);
        if (subcommand === '') {
            // 无参数时:先列出 provider,选中后再展示其模型列表
            const text = `${ENV.I18N.command.help.img}\n\n${agentSummary(agent)}`;
            const current = currentProvider('image');
            if (!current) {
                return sender.sendPlainText(text);
            }
            return sender.sendRawMessage({
                chat_id: message.chat.id,
                text: `${text}\n${ENV.I18N.callback_query.select_provider}`,
                reply_markup: providerKeyboard('image', providerPage('image', current.index), current.id),
            });
        }
        try {
            if (!agent) {
                return sender.sendPlainText(
                    'Em chưa có mô hình vẽ ảnh. Anh chọn một mô hình ảnh trong cài đặt giúp em nha.',
                );
            }
            const api = createTelegramBotAPI(context.SHARE_CONTEXT.botToken);
            setTimeout(
                () =>
                    api
                        .sendChatAction({
                            chat_id: message.chat.id,
                            action: 'upload_photo',
                        })
                        .catch(console.error),
                0,
            );
            const img = await agent.generate(subcommand);
            const resp = await sender.sendPhoto(img);
            if (!resp.ok) {
                return sender.sendPlainText(
                    `Ui, em vẽ xong mà chưa gửi qua Telegram được.\nChi tiết · ${resp.statusText}`,
                );
            }
            return resp;
        } catch (e) {
            return sender.sendPlainText(`Ui, em chưa làm xong được.\nChi tiết · ${(e as Error).message}`);
        }
    };
}

export class HelpCommandHandler implements CommandHandler {
    command = '/help';
    scopes = ['all_private_chats', 'all_chat_administrators'];
    handle = async (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        const sender = context.senderForMessage(message);
        const isPrivate = message.chat.type === 'private';
        const isOwner = isOwnerPrivateChat(message.chat, message.from);
        const page = toolkitPage(!isPrivate);
        let helpMsg = `${page.text}\n`;
        for (const cmd of ENV.CONFIG.customCommands) {
            if (cmd.enabled && cmd.description) {
                helpMsg += `${cmd.command}：${cmd.description}\n`;
            }
        }
        for (const plugin of ENV.CONFIG.plugins) {
            if (plugin.enabled && plugin.description) {
                helpMsg += `${plugin.command}：${plugin.description}\n`;
            }
        }
        if (isOwner && ENV.DATABASE?.list) {
            helpMsg += [
                '',
                '🛡 Anh chạm ô Quản trị nhóm ở dưới là em mở bảng cho anh, ne~',
                '/ketnoinhom — Xem nhóm đang kết nối hoặc đổi nhóm',
                '/quanlynhom — Xem các lệnh quản trị',
                '/tukhoa xin ipa — Chỉ gửi cụm từ, em tự mở kho khi có người nhắn “xin ipa”',
                '/khoatu <từ hoặc cụm từ> — Thêm từ cấm',
                '/duyetlink — Mở hàng chờ duyệt link',
                '',
                'Để thêm file IPA, gửi hoặc chuyển tiếp tệp .ipa vào chat riêng này. Anh chạm Gỡ file IPA để dọn kho nha.',
            ].join('\n');
        }
        if (isOwner) {
            helpMsg += [
                '',
                '',
                'Cài đặt của chủ bot',
                '/setenv settings.startMessage=<lời chào> — Đổi lời chào /start',
                '/setenv settings.systemInitMessage=<hướng dẫn> — Đổi cách AI trả lời',
                '/setenv settings.assistantPersona=<tính cách> — Đổi giọng trò chuyện của bot',
            ].join('\n');
        }
        return sender.sendRawMessage({
            chat_id: message.chat.id,
            message_thread_id: message.message_thread_id,
            text: helpMsg,
            reply_markup:
                isOwner && ENV.DATABASE?.list
                    ? {
                          inline_keyboard: [
                              [GROUP_PANEL_BUTTON],
                              [IPA_REMOVE_BUTTON],
                              ...page.reply_markup.inline_keyboard,
                          ],
                      }
                    : page.reply_markup,
        });
    };
}

class BaseNewCommandHandler {
    static async handle(
        showID: boolean,
        message: Telegram.Message,
        subcommand: string,
        context: WorkerContext,
    ): Promise<Response> {
        await ENV.DATABASE.delete(context.SHARE_CONTEXT.chatHistoryKey);
        const text = ENV.I18N.command.new.new_chat_start + (showID ? `(${message.chat.id})` : '');
        const params: Telegram.SendMessageParams = {
            chat_id: message.chat.id,
            text,
        };
        if (showID && message.chat.type === 'private') {
            Object.assign(params, privateStartMessage(text, message));
        }
        if (params.reply_markup) {
            return context.api.sendMessage(params);
        }
        if (ENV.CONFIG.settings.showReplyButton && !isGroupChat(message.chat.type)) {
            params.reply_markup = {
                keyboard: [[{ text: '/new' }, { text: '/redo' }]],
                selective: true,
                resize_keyboard: true,
                one_time_keyboard: false,
            };
        } else {
            params.reply_markup = {
                remove_keyboard: true,
                selective: true,
            };
        }
        return context.api.sendMessage(params);
    }
}

export class NewCommandHandler extends BaseNewCommandHandler implements CommandHandler {
    command = '/new';
    scopes = ['all_private_chats', 'all_group_chats', 'all_chat_administrators'];
    handle = async (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        return BaseNewCommandHandler.handle(false, message, subcommand, context);
    };
}

export class StartCommandHandler extends BaseNewCommandHandler implements CommandHandler {
    command = '/start';
    scopes = ['all_private_chats'];
    handle = async (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        return BaseNewCommandHandler.handle(true, message, subcommand, context);
    };
}

/**
 * 解析管理后台地址:ENV.publicBaseUrl(环境变量 PUBLIC_BASE_URL 优先于 KV 配置),
 * 都未设置时从已注册的 webhook 地址推断公网域名(/init 绑定过即可用)。
 */
async function adminPanelUrl(context: WorkerContext): Promise<string | null> {
    const base = ENV.publicBaseUrl?.replace(/\/+$/, '');
    if (base) {
        return `${base}/admin`;
    }
    try {
        const api = createTelegramBotAPI(context.SHARE_CONTEXT.botToken);
        const info = (await api.getWebhookInfo().then(r => r.json())) as { result?: { url?: string } };
        const url = info?.result?.url;
        if (url?.startsWith('https://')) {
            return `${new URL(url).origin}/admin`;
        }
    } catch {
        // ignore, fall through to null
    }
    return null;
}

async function sendAdminPanel(message: Telegram.Message, context: WorkerContext): Promise<Response> {
    const sender = context.senderForMessage(message);
    const url = await adminPanelUrl(context);
    if (!url) {
        return sender.sendPlainText(
            'Em chưa tìm được địa chỉ bảng cài đặt. Anh liên kết webhook trên trang /init trước nha.',
        );
    }
    const params: Telegram.SendMessageParams = {
        chat_id: message.chat.id,
        text: '⚙️ Anh chạm ô dưới để em mở bảng cài đặt nha, ne~',
        reply_markup: {
            inline_keyboard: [[{ text: '⚙️ Mở cài đặt', web_app: { url } }]],
        },
    };
    return sender.sendRawMessage(params);
}

/** 打开管理后台(Telegram Mini App) */
export class AdminCommandHandler implements CommandHandler {
    command = '/admin';
    scopes = ['all_private_chats'];
    needAuth = TELEGRAM_AUTH_CHECKER.default;
    privileged = true;
    handle = (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        return sendAdminPanel(message, context);
    };
}

export class VersionCommandHandler implements CommandHandler {
    command = '/version';
    scopes = ['all_private_chats', 'all_chat_administrators'];
    handle = async (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        const sender = context.senderForMessage(message);
        const current = {
            ts: ENV.BUILD_TIMESTAMP,
            sha: ENV.BUILD_VERSION,
        };
        try {
            const info = `https://raw.githubusercontent.com/TBXark/ChatGPT-Telegram-Workers/${ENV.CONFIG.settings.updateBranch}/dist/buildinfo.json`;
            const online = (await fetch(info).then(r => r.json())) as { ts: number; sha: string };
            const timeFormat = (ts: number): string => {
                return new Date(ts * 1000).toLocaleString('vi-VN', {});
            };
            if (current.ts < online.ts) {
                const text = `Em thấy có bản mới rồi, yo~\nBản mới · ${online.sha} (${timeFormat(online.ts)})\nBản đang dùng · ${current.sha} (${timeFormat(current.ts)})`;
                return sender.sendPlainText(text);
            }
            return sender.sendPlainText(
                `Em đang chạy phiên bản mới nhất rồi, yo~\n${current.sha} · ${timeFormat(current.ts)}`,
            );
        } catch (e) {
            return sender.sendPlainText(`Ui, em chưa làm xong được.\nChi tiết · ${(e as Error).message}`);
        }
    };
}

/** 只读展示当前配置摘要 */
export class SystemCommandHandler implements CommandHandler {
    command = '/system';
    scopes = ['all_private_chats', 'all_chat_administrators'];
    needAuth = TELEGRAM_AUTH_CHECKER.default;
    privileged = true;
    handle = async (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        const sender = context.senderForMessage(message);
        const config = ENV.CONFIG;
        const chatAgent = loadChatLLM(config);
        const imageAgent = loadImageGen(config);
        const agent = {
            chat: agentSummary(chatAgent),
            image: agentSummary(imageAgent),
            chatProviders: config.chatProviders.filter(p => p.enabled).map(p => p.id),
            imageProviders: config.imageProviders.filter(p => p.enabled).map(p => p.id),
        };
        let msg = `<strong>AGENT</strong><pre>${escapeHtml(JSON.stringify(agent, null, 2))}</pre>`;
        if (config.settings.devMode) {
            const baseUrl = config.settings.publicBaseUrl;
            msg += `\n\n<strong>ADMIN</strong><pre>${escapeHtml(JSON.stringify({ publicBaseUrl: baseUrl || '(unset)' }, null, 2))}</pre>`;
        }
        return sender.sendRichText(msg, 'HTML');
    };
}

export class RedoCommandHandler implements CommandHandler {
    command = '/redo';
    scopes = ['all_private_chats', 'all_group_chats', 'all_chat_administrators'];
    handle = async (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        const mf = (history: Message[], message: Message | null): HistoryModifierResult => {
            let nextMessage = message;
            if (!(history && Array.isArray(history) && history.length > 0)) {
                throw new Error('History not found');
            }
            const historyCopy = structuredClone(history);
            while (true) {
                const data = historyCopy.pop();
                if (data === undefined || data === null) {
                    break;
                } else if (data.role === 'user') {
                    nextMessage = data;
                    break;
                }
            }
            if (subcommand) {
                nextMessage = {
                    role: 'user',
                    content: subcommand,
                };
            }
            if (nextMessage === null) {
                throw new Error('Redo message not found');
            }
            return { history: historyCopy, message: nextMessage };
        };
        return chatWithMessage(message, null, context, mf);
    };
}

/**
 * /models:两步 InlineKeyboard —— 先分页选 provider(`mp:{page}`),
 * 再分页选模型(`ml:{i}:{page}` / `m:{i}:{j}` 切换),由 CallbackQueryHandler 处理。
 */
export class ModelsCommandHandler implements CommandHandler {
    command = '/models';
    scopes = ['all_private_chats', 'all_group_chats', 'all_chat_administrators'];
    handle = async (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        const sender = context.senderForMessage(message);
        const current = currentProvider('chat');
        if (!current) {
            return sender.sendPlainText(
                'Kệ mô hình còn trống mất rồi. Anh thêm nhà cung cấp trong cài đặt giúp em nha.',
            );
        }
        return sender.sendRawMessage({
            chat_id: message.chat.id,
            text: `${agentSummary(loadChatLLM(ENV.CONFIG))}\n${ENV.I18N.callback_query.select_provider}`,
            reply_markup: providerKeyboard('chat', providerPage('chat', current.index), current.id),
        });
    };
}

export class EchoCommandHandler implements CommandHandler {
    command = '/echo';
    handle = (message: Telegram.Message, subcommand: string, context: WorkerContext): Promise<Response> => {
        let msg = '<pre>';
        msg += escapeHtml(JSON.stringify({ message }, null, 2));
        msg += '</pre>';
        return context.senderForMessage(message).sendRichText(msg, 'HTML');
    };
}
