import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from './context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { MessageSender } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat } from './auth';
import { IOS_SOURCES } from './toolkit/content';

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

async function fileKey(fileUniqueId: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fileUniqueId));
    return [...new Uint8Array(digest, 0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function saveFile(message: Telegram.Message, context: WorkerContext): Promise<Response | null> {
    const document = message.document;
    if (message.chat.type !== 'private' || !document?.file_name?.toLowerCase().endsWith('.ipa')) {
        return null;
    }
    const sender = MessageSender.fromMessage(context.SHARE_CONTEXT.botToken, message);
    if (!message.from || message.from.is_bot || String(message.from.id) !== ENV.ADMIN_ID) {
        return sender.sendPlainText('Tài khoản quản trị mới có thể thêm file vào danh sách IPA.');
    }
    const file: IpaFile = { name: Array.from(document.file_name).slice(0, 180).join(''), fileId: document.file_id };
    try {
        const key = `${FILE_PREFIX}${await fileKey(document.file_unique_id)}`;
        await ENV.DATABASE.put(key, JSON.stringify(file), { metadata: { name: file.name } });
        return sender.sendPlainText(`Đã thêm ${file.name} vào mục Lấy File IPA.`);
    } catch {
        return sender.sendPlainText('Bot chưa lưu được file IPA. Bạn thử gửi lại nhé.');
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

async function libraryPage(page: number): Promise<{ text: string; reply_markup?: Telegram.InlineKeyboardMarkup }> {
    const files = await libraryFiles();
    if (!files.length) {
        return {
            text: [
                '📦 Kho file IPA',
                'Chưa có file IPA do quản trị viên đăng. Bạn có thể mở các nguồn iOS chính thức bên dưới.',
                'TestFlight để thử bản beta khi có lời mời. VLC để mở video và âm thanh. iSH để dùng terminal trên iPhone.',
            ].join('\n\n'),
            reply_markup: { inline_keyboard: IOS_SOURCES.map(([text, url]) => [{ text, url }]) },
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
    keyboard.push([{ text: '🍏 Nguồn app iOS chính thức', callback_data: 'toolkit:ios' }]);
    return {
        text: `Danh sách file IPA (${current + 1}/${pages})\nChạm tên file để nhận. Tìm nhanh bằng /timipa kèm tên hoặc phiên bản.`,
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

async function searchLibrary(sender: MessageSender, text: string, botName?: string): Promise<Response> {
    const query = text.trim();
    if (!query || query.length > 80) {
        return sender.sendPlainText('Gõ /timipa tên hoặc phiên bản cần tìm. Ví dụ /timipa 3105 3.0.');
    }
    const terms = searchable(query).split(/\s+/);
    const matches = (await libraryFiles()).filter(file => {
        const name = searchable(file.name);
        return terms.every(term => name.includes(term));
    });
    const keyboard: Telegram.InlineKeyboardButton[][] = matches
        .slice(0, PAGE_SIZE)
        .map(file => [
            botName
                ? { text: file.name, url: `https://t.me/${botName}?start=ipa_file_${file.id}` }
                : { text: file.name, callback_data: `ipa:file:${file.id}` },
        ]);
    keyboard.push([{ text: '🍏 Nguồn app iOS chính thức', callback_data: 'toolkit:ios' }]);
    const summary = matches.length
        ? `Tìm được ${matches.length} tệp.${matches.length > PAGE_SIZE ? ` Hiện ${PAGE_SIZE} tệp đầu, hãy thêm tên hoặc số bản để lọc hẹp.` : ''}`
        : 'Mình chưa tìm thấy tệp này. Bạn có thể thử một phần tên hoặc mở nguồn app iOS chính thức.';
    return sender.sendRawMessage({
        chat_id: sender.context.chat_id,
        text: `🔎 Kho IPA · ${query}\n\n${summary}${botName && matches.length ? '\nChạm tên file để nhận trong chat riêng.' : ''}`,
        reply_markup: { inline_keyboard: keyboard },
    });
}

async function sendLibraryFile(sender: MessageSender, id: string): Promise<Response> {
    const saved = await ENV.DATABASE.get(`${FILE_PREFIX}${id}`);
    if (!saved) {
        return sender.sendPlainText('File IPA này không còn trong danh sách.');
    }
    const file = JSON.parse(saved) as IpaFile;
    const response = await sender.api.sendDocument({ chat_id: sender.context.chat_id, document: file.fileId });
    return response.ok ? response : sender.sendPlainText('Bot chưa gửi được file IPA. Bạn thử lại nhé.');
}

async function handleLibraryButton(query: Telegram.CallbackQuery, context: WorkerContext): Promise<Response | null> {
    const message = query.message;
    const data = query.data || '';
    const fileMatch = FILE_ACTION.exec(data);
    const pageMatch = PAGE_ACTION.exec(data);
    if (
        !message ||
        message.chat.type !== 'private' ||
        message.chat.id !== query.from.id ||
        (!fileMatch && !pageMatch && data !== OPEN_LIBRARY)
    ) {
        return null;
    }
    const sender = MessageSender.fromCallbackQuery(context.SHARE_CONTEXT.botToken, query);
    const api = sender.api;
    await api.answerCallbackQuery({ callback_query_id: query.id }).catch(() => undefined);
    try {
        if (fileMatch) {
            return await sendLibraryFile(sender, fileMatch[1]);
        }
        const page = await libraryPage(pageMatch ? Number(pageMatch[1]) : 0);
        const params = { chat_id: message.chat.id, ...page };
        return pageMatch
            ? await api.editMessageText({ ...params, message_id: message.message_id })
            : await sender.sendRawMessage(params);
    } catch {
        return sender.sendPlainText('Bot chưa mở được danh sách IPA. Bạn thử lại nhé.');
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
    const settings = ENV.CONFIG.settings;
    const privateChat = message.chat.type === 'private';
    const allowedGroup =
        isGroupChat(message.chat.type) &&
        (settings.allowAllUsers ||
            (settings.groupChatBotEnable && settings.allowedGroupIds.includes(String(message.chat.id))));
    const search = SEARCH.exec(text);
    if (search && (privateChat || allowedGroup)) {
        const sender = MessageSender.fromMessage(context.SHARE_CONTEXT.botToken, message);
        try {
            let name: string | undefined;
            if (allowedGroup || search[1]) {
                const bot = await sender.api.getMeWithReturns();
                name = bot.result?.username;
                if (
                    !name ||
                    !/^[a-z0-9_]{5,32}$/i.test(name) ||
                    (search[1] && search[1].toLowerCase() !== name.toLowerCase())
                ) {
                    return new Response(null);
                }
            }
            return await searchLibrary(sender, search[2] || '', allowedGroup ? name : undefined);
        } catch {
            return sender.sendPlainText('Mình chưa tìm được trong kho IPA. Bạn thử lại nhé.');
        }
    }
    if (groupCommand && allowedGroup) {
        const sender = MessageSender.fromMessage(context.SHARE_CONTEXT.botToken, message);
        try {
            const bot = await sender.api.getMeWithReturns();
            const name = bot.result.username;
            if (!name || (groupCommand[2] && groupCommand[2].toLowerCase() !== name.toLowerCase())) {
                return new Response(null);
            }
            const greeting = settings.startMessage.trim() || 'Chào cả nhóm!';
            return await sender.sendRawMessage({
                chat_id: message.chat.id,
                text:
                    groupCommand[1].toLowerCase() === 'start'
                        ? `${greeting}\n\nChạm nút bên dưới để mở kho IPA trong chat riêng.`
                        : 'Chạm nút bên dưới để mở kho IPA trong chat riêng với mình.',
                reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
                reply_markup: {
                    inline_keyboard: [
                        [{ text: 'Lấy File IPA', url: `https://t.me/${name}?start=ipa` }],
                        ...(groupCommand[1].toLowerCase() === 'start'
                            ? [[{ text: '🧩 Tiện ích của mình', url: `https://t.me/${name}?start=menu` }]]
                            : []),
                    ],
                },
            });
        } catch {
            return sender.sendPlainText('Mở chat riêng với mình rồi gửi /ipa để lấy file nhé.');
        }
    }
    const fileLink = privateChat ? FILE_LINK.exec(text) : null;
    if (privateChat && (fileLink || text === '/ipa' || /^\/start\s+ipa$/i.test(text))) {
        const sender = MessageSender.fromMessage(context.SHARE_CONTEXT.botToken, message);
        try {
            if (fileLink) {
                return await sendLibraryFile(sender, fileLink[1]);
            }
            return await sender.sendRawMessage({ chat_id: message.chat.id, ...(await libraryPage(0)) });
        } catch {
            return sender.sendPlainText('Bot chưa mở được danh sách IPA. Bạn thử lại nhé.');
        }
    }
    return message.document ? saveFile(message, context) : null;
}
