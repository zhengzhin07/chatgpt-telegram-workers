import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from './context';
import { ENV } from '@chatgpt-telegram-workers/config';
import type { MessageSender } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat } from './auth';

const FILE_PREFIX = 'ipa:library:';
const PAGE_SIZE = 10;
const OPEN_LIBRARY = 'ipa:open';
const FILE_ACTION = /^ipa:file:([a-f0-9]{32})$/;
const PAGE_ACTION = /^ipa:page:(\d{1,8})$/;
const FILE_LINK = /^\/start\s+ipa_file_([a-f0-9]{32})$/;
const SEARCH = /^\/timipa(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i;

interface IpaFile {
    name: string;
    fileId: string;
}

export const IPA_LIBRARY_KEYBOARD: Telegram.InlineKeyboardMarkup = {
    inline_keyboard: [[{ text: 'Lấy File IPA', callback_data: OPEN_LIBRARY }]],
};

function libraryAvailable(chat: Telegram.Chat): boolean {
    const settings = ENV.CONFIG.settings;
    return (
        chat.type === 'private' ||
        (isGroupChat(chat.type) &&
            (settings.allowAllUsers ||
                (settings.groupChatBotEnable && settings.allowedGroupIds.includes(String(chat.id)))))
    );
}

async function fileKey(fileUniqueId: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fileUniqueId));
    return [...new Uint8Array(digest, 0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function saveFile(message: Telegram.Message, context: WorkerContext): Promise<Response | null> {
    const document = message.document;
    if (message.chat.type !== 'private' || !document?.file_name?.toLowerCase().endsWith('.ipa')) {
        return null;
    }
    const sender = context.senderForMessage(message);
    if (!message.from || message.from.is_bot || String(message.from.id) !== ENV.ADMIN_ID) {
        return sender.sendPlainText(
            'Tài khoản quản trị mới thêm file vào kho được nha. Nếu bạn muốn lấy file, gõ /ipa nè 🌸',
        );
    }
    const file: IpaFile = { name: Array.from(document.file_name).slice(0, 180).join(''), fileId: document.file_id };
    try {
        const key = `${FILE_PREFIX}${await fileKey(document.file_unique_id)}`;
        await ENV.DATABASE.put(key, JSON.stringify(file), { metadata: { name: file.name } });
        return sender.sendPlainText(`📦 Đã thêm ${file.name} vào kho rồi nhé. Thêm một món lên kệ, hì~`);
    } catch {
        return sender.sendPlainText('Ui, mình chưa cất được file vào kho. Bạn gửi lại giúp mình nha.');
    }
}

async function libraryFiles(): Promise<{ id: string; name: string }[]> {
    const database = ENV.DATABASE;
    const files: { id: string; name: string }[] = [];
    let cursor: string | undefined;
    do {
        const result = await database.list!({ prefix: FILE_PREFIX, cursor });
        for (const key of result.keys) {
            const metadata = key.metadata as { name?: unknown } | undefined;
            if (typeof metadata?.name === 'string') {
                files.push({ id: key.name.slice(FILE_PREFIX.length), name: metadata.name });
            }
        }
        cursor = result.list_complete ? undefined : result.cursor;
    } while (cursor);
    return files.sort((a, b) => a.name.localeCompare(b.name, 'vi', { numeric: true }) || a.id.localeCompare(b.id));
}

async function libraryPage(page: number): Promise<{ text: string; reply_markup: Telegram.InlineKeyboardMarkup }> {
    const files = await libraryFiles();
    if (!files.length) {
        return {
            text: '📦 Kho IPA của mình\n\nƠ, kệ còn trống trơn! Chưa có file IPA nào hết. Chủ bot gửi hoặc chuyển tiếp tệp .ipa vào chat riêng để mình xếp lên kệ nha 🌱',
            reply_markup: { inline_keyboard: [] },
        };
    }
    const pages = Math.ceil(files.length / PAGE_SIZE);
    const current = Math.min(page, pages - 1);
    const keyboard: Telegram.InlineKeyboardButton[][] = files
        .slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
        .map(file => [{ text: file.name, callback_data: `ipa:file:${file.id}` }]);
    const arrows: Telegram.InlineKeyboardButton[] = [];
    if (current > 0) {
        arrows.push({ text: '‹ Trang trước', callback_data: `ipa:page:${current - 1}` });
    }
    if (current + 1 < pages) {
        arrows.push({ text: 'Trang sau ›', callback_data: `ipa:page:${current + 1}` });
    }
    if (arrows.length) {
        keyboard.push(arrows);
    }
    return {
        text: `📦 Kho IPA của mình · Trang ${current + 1}/${pages}\n\nTada~ Mình xếp file sẵn rồi đó! Chạm vào tên file bên dưới, mình gửi ngay ở đây nha 🌸\n\nBiết tên app rồi thì gõ /timipa kèm tên hoặc phiên bản cho đỡ lật từng trang nhé.`,
        reply_markup: { inline_keyboard: keyboard },
    };
}

function searchable(value: string): string {
    return value
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{Mark}+/gu, '')
        .replace(/đ/g, 'd');
}

async function searchLibrary(sender: MessageSender, text: string, thread?: number): Promise<Response> {
    const query = text.trim();
    if (!query || query.length > 80) {
        return sender.sendPlainText(
            'Bạn muốn mình tìm file nào nè? Gõ /timipa kèm tên hoặc phiên bản, như /timipa 3105 3.0 nha 🔎',
        );
    }
    const terms = searchable(query).split(/\s+/);
    const matches = (await libraryFiles()).filter(file => {
        const name = searchable(file.name);
        return terms.every(term => name.includes(term));
    });
    const keyboard: Telegram.InlineKeyboardButton[][] = matches
        .slice(0, PAGE_SIZE)
        .map(file => [{ text: file.name, callback_data: `ipa:file:${file.id}` }]);
    const summary = matches.length
        ? `A, mình tìm được ${matches.length} file rồi nè!${matches.length > PAGE_SIZE ? ` Mình để ${PAGE_SIZE} file đầu bên dưới. Thêm số phiên bản nếu bạn muốn tìm sát hơn nha.` : ''}`
        : 'Hừm~ Mình lục kệ rồi mà chưa thấy. Bạn thử gõ một phần tên, hoặc mở /ipa xem cả kho nha.';
    return sender.sendRawMessage({
        chat_id: sender.context.chat_id,
        message_thread_id: thread,
        text: `🔎 Kho IPA · ${query}\n\n${summary}${matches.length ? '\nChạm tên file, mình gửi ngay nhé 🌸' : ''}`,
        reply_markup: { inline_keyboard: keyboard },
    });
}

async function sendLibraryFile(sender: MessageSender, id: string, thread?: number): Promise<Response> {
    const saved = await ENV.DATABASE.get(`${FILE_PREFIX}${id}`);
    if (!saved) {
        return sender.sendPlainText('Ơ, file này đã rời kệ mất rồi. Mở /ipa để mình dẫn bạn xem kho mới nhé.');
    }
    const file = JSON.parse(saved) as IpaFile;
    const response = await sender.api.sendDocument({
        chat_id: sender.context.chat_id,
        message_thread_id: thread,
        document: file.fileId,
        caption: '🎀 File của bạn đây~ Mình gửi tới tận chat rồi nè!',
    });
    return response.ok
        ? response
        : sender.sendPlainText('Ui, file chưa gửi qua được. Bạn chạm tên file lại giúp mình nha.');
}

async function handleLibraryButton(query: Telegram.CallbackQuery, context: WorkerContext): Promise<Response | null> {
    const message = query.message;
    const data = query.data || '';
    const fileMatch = FILE_ACTION.exec(data);
    const pageMatch = PAGE_ACTION.exec(data);
    if (
        !message ||
        !libraryAvailable(message.chat) ||
        (message.chat.type === 'private' && message.chat.id !== query.from.id) ||
        (!fileMatch && !pageMatch && data !== OPEN_LIBRARY)
    ) {
        return null;
    }
    const sender = context.senderForCallback(query);
    const api = sender.api;
    const thread = 'message_thread_id' in message ? message.message_thread_id : undefined;
    await api.answerCallbackQuery({ callback_query_id: query.id }).catch(() => undefined);
    try {
        if (fileMatch) {
            return await sendLibraryFile(sender, fileMatch[1], thread);
        }
        const page = await libraryPage(pageMatch ? Number(pageMatch[1]) : 0);
        const params = { chat_id: message.chat.id, ...page };
        return pageMatch
            ? await api.editMessageText({ ...params, message_id: message.message_id })
            : await sender.sendRawMessage({ ...params, message_thread_id: thread });
    } catch {
        return sender.sendPlainText('Ui, mình chưa mở được kho IPA. Bạn thử lại xíu nha.');
    }
}

export async function handleIpaLibrary(update: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    if (!ENV.DATABASE?.list) {
        return null;
    }
    if (update.callback_query?.data?.startsWith('ipa:')) {
        return handleLibraryButton(update.callback_query, context);
    }
    const message = update.message;
    if (!message) {
        return null;
    }
    const text = message.text?.trim() || '';
    const groupCommand = /^\/(start|ipa)(?:@([a-z0-9_]+))?$/i.exec(text);
    const privateChat = message.chat.type === 'private';
    const available = libraryAvailable(message.chat);
    const search = SEARCH.exec(text);
    if (search && available) {
        const sender = context.senderForMessage(message);
        try {
            if (search[1]) {
                const bot = await sender.api.getMeWithReturns();
                if (bot.result?.username?.toLowerCase() !== search[1].toLowerCase()) {
                    return new Response(null);
                }
            }
            return await searchLibrary(sender, search[2] || '', message.message_thread_id);
        } catch {
            return sender.sendPlainText('Kho IPA đang làm khó mình mất rồi. Bạn thử tìm lại xíu nha.');
        }
    }
    if (groupCommand && !privateChat && available) {
        const sender = context.senderForMessage(message);
        try {
            if (
                groupCommand[2] &&
                (await sender.api.getMeWithReturns()).result?.username?.toLowerCase() !== groupCommand[2].toLowerCase()
            ) {
                return new Response(null);
            }
            const page =
                groupCommand[1].toLowerCase() === 'start'
                    ? {
                          text: `${ENV.CONFIG.settings.startMessage.trim() || 'Chào cả nhóm!'}\n\nMuốn mình lấy IPA giúp thì bấm nút bên dưới nha 🌸 Gõ /help nếu bạn muốn xem mình làm được gì nữa.`,
                          reply_markup: IPA_LIBRARY_KEYBOARD,
                      }
                    : await libraryPage(0);
            return await sender.sendRawMessage({
                chat_id: message.chat.id,
                message_thread_id: message.message_thread_id,
                ...page,
            });
        } catch {
            return sender.sendPlainText('Ui, mình chưa mở được kho IPA. Bạn thử lại xíu nha.');
        }
    }
    const fileLink = privateChat ? FILE_LINK.exec(text) : null;
    if (privateChat && (fileLink || text === '/ipa' || /^\/start\s+ipa$/i.test(text))) {
        const sender = context.senderForMessage(message);
        try {
            if (fileLink) {
                return await sendLibraryFile(sender, fileLink[1]);
            }
            return await sender.sendRawMessage({ chat_id: message.chat.id, ...(await libraryPage(0)) });
        } catch {
            return sender.sendPlainText('Ui, mình chưa mở được kho IPA. Bạn thử lại xíu nha.');
        }
    }
    return message.document ? saveFile(message, context) : null;
}
