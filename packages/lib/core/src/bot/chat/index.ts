import type { HistoryModifier, Message, Part, StreamHandler } from '@chatgpt-telegram-workers/agent';
import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { loadChatLLM, requestCompletionsFromLLM } from '@chatgpt-telegram-workers/agent';
import { ENV } from '@chatgpt-telegram-workers/config';
import { createTelegramBotAPI } from '@chatgpt-telegram-workers/telegram';

const MIN_PREVIEW_INTERVAL_MS = 1250;
const TELEGRAM_TEXT_LIMIT = 4096;

async function retryAfterMs(response: Response): Promise<number> {
    const header = Number(response.headers.get('Retry-After'));
    if (header > 0) {
        return header * 1000;
    }
    const body = (await response.json().catch(() => null)) as { parameters?: { retry_after?: number } } | null;
    return Math.max(0, body?.parameters?.retry_after ?? 0) * 1000;
}

export async function chatWithMessage(
    message: Telegram.Message,
    params: Message | null,
    context: WorkerContext,
    modifier: HistoryModifier | null,
): Promise<Response> {
    const sender = context.senderForMessage(message);
    try {
        const config = ENV.CONFIG;
        const agent = loadChatLLM(config);
        if (agent === null) {
            return sender.sendPlainText(
                'Ui, em chưa có mô hình AI để trò chuyện. Nhờ chủ bot chọn mô hình trong /models giúp em nha 🌱',
            );
        }
        void sender.api.sendChatAction({ chat_id: message.chat.id, action: 'typing' }).catch(console.error);

        let preview: Promise<void> | null = null;
        let nextPreviewAt = 0;
        let retryAt = 0;
        const onStream: StreamHandler | null = config.settings.streamMode
            ? async text => {
                  const now = Date.now();
                  if (preview || now < nextPreviewAt || text.length > TELEGRAM_TEXT_LIMIT || !text.trim()) {
                      return;
                  }
                  nextPreviewAt = now + MIN_PREVIEW_INTERVAL_MS;
                  // Keep reading the model stream while Telegram processes the previous preview.
                  preview = sender
                      .sendPlainText(text)
                      .then(async response => {
                          if (response.status === 429) {
                              nextPreviewAt = Infinity;
                              retryAt = Date.now() + (await retryAfterMs(response));
                          } else if (response.ok) {
                              const { result } = (await response.json()) as Telegram.ResponseWithMessage;
                              sender.update({ message_id: result.message_id });
                          }
                      })
                      .catch(console.error)
                      .finally(() => {
                          preview = null;
                      });
              }
            : null;

        let answer: string;
        try {
            answer = await requestCompletionsFromLLM(
                params,
                context.SHARE_CONTEXT.chatHistoryKey,
                config,
                agent,
                modifier,
                onStream,
            );
        } finally {
            await preview;
            const delay = retryAt - Date.now();
            if (delay > 0) {
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
        const response = await sender.sendRichText(answer);
        if (response.status === 429 && answer.length <= TELEGRAM_TEXT_LIMIT) {
            const delay = await retryAfterMs(response.clone());
            if (delay > 0) {
                await new Promise(resolve => setTimeout(resolve, delay));
                return sender.sendRichText(answer);
            }
        }
        return response;
    } catch (e) {
        let errMsg = `Ui, em chưa nhận được câu trả lời từ mô hình.\nChi tiết · ${(e as Error).message}`;
        if (errMsg.length > 2048) {
            // 裁剪错误信息 最长2048
            errMsg = errMsg.substring(0, 2048);
        }
        return sender.sendPlainText(errMsg);
    }
}

export async function extractImageURL(fileId: string | null, context: WorkerContext): Promise<URL | null> {
    if (!fileId) {
        return null;
    }
    const api = createTelegramBotAPI(context.SHARE_CONTEXT.botToken);
    const file = await api.getFileWithReturns({ file_id: fileId });
    const filePath = file.result.file_path;
    if (filePath) {
        const url = URL.parse(
            `${ENV.CONFIG.settings.telegramApiDomain}/file/bot${context.SHARE_CONTEXT.botToken}/${filePath}`,
        );
        if (url) {
            return url;
        }
    }
    return null;
}

export function extractImageFileID(message: Telegram.Message): string | null {
    if (message.photo && message.photo.length > 0) {
        const offset = ENV.CONFIG.settings.telegramPhotoSizeOffset;
        const length = message.photo.length;
        const sizeIndex = Math.max(0, Math.min(offset >= 0 ? offset : length + offset, length - 1));
        return message.photo[sizeIndex]?.file_id;
    } else if (message.document && message.document.thumbnail) {
        return message.document.thumbnail.file_id;
    }
    return null;
}

export async function extractUserMessageItem(message: Telegram.Message, context: WorkerContext): Promise<Message> {
    const settings = ENV.CONFIG.settings;
    let text = message.text || message.caption || '';
    const urls = await extractImageURL(extractImageFileID(message), context).then(u => (u ? [u] : []));
    if (
        settings.extraMessageContext &&
        message.reply_to_message &&
        message.reply_to_message.from &&
        `${message.reply_to_message.from.id}` !== `${context.SHARE_CONTEXT.botId}` // ignore bot reply
    ) {
        const extraText = message.reply_to_message.text || message.reply_to_message.caption || '';
        if (extraText) {
            text = `${text}\nThe following is the referenced context: ${extraText}`;
        }
        if (settings.extraMessageMediaCompatible.includes('image') && message.reply_to_message.photo) {
            const url = await extractImageURL(extractImageFileID(message.reply_to_message), context);
            if (url) {
                urls.push(url);
            }
        }
    }
    const params: Message = {
        role: 'user',
        content: text,
    };
    if (urls.length > 0) {
        const contents = new Array<Part>();
        if (text) {
            contents.push({ type: 'text', text });
        }
        for (const url of urls) {
            contents.push({ type: 'image', image: url });
        }
        params.content = contents;
    }
    return params;
}
