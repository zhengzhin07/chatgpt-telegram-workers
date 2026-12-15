import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from './context';
import { ENV } from '@chatgpt-telegram-workers/config';
import type { MessageSender } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat, isOwnerPrivateChat } from './auth';

const FILE_PREFIX = 'ipa:library:';
const PAGE_SIZE = 10;
const IPA_LIST_LIFETIME_MS = 30_000;
const OPEN_LIBRARY = 'ipa:open';
const SEARCH_LIBRARY = 'ipa:search';
const MANAGE_LIBRARY = 'ipa:manage';
const SEARCH_PROMPT = '🔎 Anh gửi tên app hoặc phiên bản ngay dưới tin này, em lục kệ cho nha, ne~';
const FILE_ACTION = /^ipa:file:([a-f0-9]{32})$/;
const PAGE_ACTION = /^ipa:page:(\d{1,8})$/;
const MANAGE_PAGE = /^ipa:manage(?::(\d{1,8}))?$/;
const REMOVE_ACTION = /^ipa:rm:([a-f0-9]{32}):(\d{1,8})(?::([a-f0-9]{12}))?$/;
const FILE_LINK = /^\/start\s+ipa_file_([a-f0-9]{32})$/;
const SEARCH = /^\/timipa(?:@([a-z0-9_]+))?(?:\s+([\s\S]+))?$/i;

interface IpaFile {
    name: string;
    fileId: string;
    revision?: string;
}

export const IPA_LIBRARY_KEYBOARD: Telegram.InlineKeyboardMarkup = {
    inline_keyboard: [[{ text: 'Lấy File IPA', callback_data: OPEN_LIBRARY }]],
};
export const IPA_SEARCH_BUTTON = { text: '🔎 Tìm File IPA', callback_data: SEARCH_LIBRARY } as const;
export const IPA_REMOVE_BUTTON = { text: '🗑 Gỡ file IPA', callback_data: MANAGE_LIBRARY } as const;

function libraryAvailable(chat: Telegram.Chat): boolean {
    const settings = ENV.CONFIG.settings;
    return (
        chat.type === 'private' ||
        (isGroupChat(chat.type) &&
            (settings.allowAllUsers ||
                (settings.groupChatBotEnable && settings.allowedGroupIds.includes(String(chat.id)))))
    );
}

async function fileDigest(value: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return [...new Uint8Array(digest, 0, 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function saveFile(message: Telegram.Message, context: WorkerContext): Promise<Response | null> {
    const document = message.document;
    if (message.chat.type !== 'private' || !document?.file_name?.toLowerCase().endsWith('.ipa')) {
        return null;
    }
    const sender = context.senderForMessage(message);
    if (!isOwnerPrivateChat(message.chat, message.from)) {
        return sender.sendPlainText(
            'Em để chủ bot cất file vào kho nha. Anh muốn lấy file thì chạm ô Lấy File IPA, ne~ 🌸',
        );
    }
    const file: IpaFile = {
        name: Array.from(document.file_name).slice(0, 180).join(''),
        fileId: document.file_id,
        revision: crypto.randomUUID(),
    };
    try {
        const key = `${FILE_PREFIX}${await fileDigest(document.file_unique_id)}`;
        await ENV.DATABASE.put(key, JSON.stringify(file), { metadata: { name: file.name } });
        return sender.sendPlainText(`📦 Em cất ${file.name} lên kệ rồi. Thêm được một món nữa, yatta!`);
    } catch {
        return sender.sendPlainText('Ui, em chưa cất được file vào kho. Anh gửi lại giúp em nha.');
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

async function libraryPage(
    page: number,
    removal?: { notice?: string; removedId?: string },
): Promise<{ text: string; reply_markup: Telegram.InlineKeyboardMarkup }> {
    const files = (await libraryFiles()).filter(file => file.id !== removal?.removedId);
    const heading = removal?.notice ? `${removal.notice}\n\n` : '';
    if (!files.length) {
        return {
            text: removal
                ? `${heading}🗑 Gỡ file IPA\n\nKệ trống rồi. Anh có thể gửi tệp .ipa mới vào đây để em cất lên nha.`
                : '📦 Kho IPA của em\n\nƠ, kệ còn trống trơn! Chưa có file IPA nào hết. Chủ bot gửi hoặc chuyển tiếp tệp .ipa vào chat riêng giúp em, ne~ 🌱',
            reply_markup: { inline_keyboard: [] },
        };
    }
    const pages = Math.ceil(files.length / PAGE_SIZE);
    const current = Math.min(page, pages - 1);
    const keyboard: Telegram.InlineKeyboardButton[][] = files
        .slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
        .map(file => [
            {
                text: file.name,
                callback_data: removal ? `ipa:rm:${file.id}:${current}` : `ipa:file:${file.id}`,
            },
        ]);
    const arrows: Telegram.InlineKeyboardButton[] = [];
    const navigation = removal ? MANAGE_LIBRARY : 'ipa:page';
    if (current > 0) {
        arrows.push({ text: '‹ Trang trước', callback_data: `${navigation}:${current - 1}` });
    }
    if (current + 1 < pages) {
        arrows.push({ text: 'Trang sau ›', callback_data: `${navigation}:${current + 1}` });
    }
    if (arrows.length) {
        keyboard.push(arrows);
    }
    return {
        text: removal
            ? `${heading}🗑 Gỡ file IPA · Trang ${current + 1}/${pages}\n\nAnh chọn file muốn gỡ khỏi kho, rồi xác nhận giúp em nha.`
            : `📦 Kho IPA của em · Trang ${current + 1}/${pages}\n\nEm xếp file sẵn cả rồi. Anh chạm tên file là em gửi ngay ở đây, yo~ 🌸\n\nMuốn tìm nhanh thì gõ /timipa kèm tên app hoặc phiên bản.`,
        reply_markup: { inline_keyboard: keyboard },
    };
}

async function sendLibraryList(context: WorkerContext, chatId: number, thread?: number): Promise<Response> {
    return context.apiWithGroupReplyLifetime(IPA_LIST_LIFETIME_MS).sendMessage({
        chat_id: chatId,
        message_thread_id: thread,
        ...(await libraryPage(0)),
    });
}

export async function openIpaLibrary(message: Telegram.Message, context: WorkerContext): Promise<Response | null> {
    if (!libraryAvailable(message.chat)) return null;
    return sendLibraryList(context, message.chat.id, message.message_thread_id);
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
            'Anh muốn em tìm file nào nè? Thử gõ /timipa kèm tên hoặc phiên bản, như /timipa 3105 3.0, ne~ 🔎',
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
        ? `A, em tìm được ${matches.length} file rồi nè!${matches.length > PAGE_SIZE ? ` Em để ${PAGE_SIZE} file đầu bên dưới. Anh thêm số phiên bản để tìm sát hơn nha.` : ''}`
        : 'Hừm, em lục kệ rồi mà chưa thấy. Anh thử gõ một phần tên, hoặc mở /ipa xem cả kho, ne~';
    return sender.sendRawMessage({
        chat_id: sender.context.chat_id,
        message_thread_id: thread,
        text: `🔎 Kho IPA · ${query}\n\n${summary}${matches.length ? '\nAnh chạm tên file, em gửi qua, ne~ 🌸' : ''}`,
        reply_markup: { inline_keyboard: keyboard },
    });
}

async function sendLibraryFile(sender: MessageSender, id: string, thread?: number): Promise<Response> {
    const saved = await ENV.DATABASE.get(`${FILE_PREFIX}${id}`);
    if (!saved) {
        return sender.sendPlainText('Ơ, file này đã rời kệ mất rồi. Anh mở /ipa để em dẫn đi xem kho mới nhé.');
    }
    const file = JSON.parse(saved) as IpaFile;
    const response = await sender.api.sendDocument({
        chat_id: sender.context.chat_id,
        message_thread_id: thread,
        document: file.fileId,
        caption: '🎀 File của anh đây. Em mang tới tận chat rồi, yo~',
    });
    return response.ok
        ? response
        : sender.sendPlainText('Ui, file chưa gửi qua được. Anh chạm tên file lại giúp em nha.');
}

async function handleRemovalButton(query: Telegram.CallbackQuery, context: WorkerContext): Promise<Response | null> {
    const message = query.message;
    const data = query.data ?? '';
    const pageMatch = MANAGE_PAGE.exec(data);
    const action = REMOVE_ACTION.exec(data);
    if (!message || (!pageMatch && !action)) return null;
    const api = context.api;
    if (!isOwnerPrivateChat(message.chat, query.from)) {
        return api.answerCallbackQuery({
            callback_query_id: query.id,
            text: 'Em để chủ bot gỡ file IPA trong chat riêng nha.',
            show_alert: true,
        });
    }
    const chatId = message.chat.id;
    const page = Number(pageMatch?.[1] ?? action?.[2] ?? 0);
    const edit = (
        content: Pick<Telegram.SendMessageParams, 'text'> & { reply_markup: Telegram.InlineKeyboardMarkup },
    ) => api.editMessageText({ chat_id: chatId, message_id: message.message_id, ...content });
    await api.answerCallbackQuery({ callback_query_id: query.id }).catch(() => undefined);
    try {
        if (!action) {
            const content = await libraryPage(page, {});
            return data === MANAGE_LIBRARY
                ? await api.sendMessage({ chat_id: chatId, ...content })
                : await edit(content);
        }
        const [, id, , confirmation] = action;
        const key = `${FILE_PREFIX}${id}`;
        const saved = await ENV.DATABASE.get(key);
        if (!saved) {
            return await edit(await libraryPage(page, { notice: 'File này đã rời kệ rồi, ne~', removedId: id }));
        }
        const file = JSON.parse(saved) as IpaFile;
        const stamp = (await fileDigest(saved)).slice(0, 12);
        if (!confirmation) {
            return await edit({
                text: `🗑 Anh muốn gỡ “${file.name}” khỏi kho IPA hả? Chốt giúp em một lần nữa nha.`,
                reply_markup: {
                    inline_keyboard: [
                        [{ text: '🗑 Xác nhận gỡ', callback_data: `ipa:rm:${id}:${page}:${stamp}` }],
                        [{ text: '‹ Giữ file', callback_data: `${MANAGE_LIBRARY}:${page}` }],
                    ],
                },
            });
        }
        if (confirmation !== stamp) {
            return await edit(
                await libraryPage(page, {
                    notice: 'File này vừa được cập nhật. Anh chọn lại giúp em để khỏi gỡ nhầm nha.',
                }),
            );
        }
        await ENV.DATABASE.delete(key);
        const notice = `✂️ Em gỡ “${file.name}” khỏi kho IPA rồi, yo~`;
        const result = await libraryPage(page, { notice, removedId: id })
            .then(edit)
            .catch(() => null);
        return result?.ok ? result : context.senderForCallback(query).sendPlainText(notice);
    } catch {
        return context
            .senderForCallback(query)
            .sendPlainText('Ui, em chưa xử lý được danh sách gỡ file. Anh thử lại nha.');
    }
}

async function handleLibraryButton(query: Telegram.CallbackQuery, context: WorkerContext): Promise<Response | null> {
    const message = query.message;
    const data = query.data || '';
    if (data.startsWith(MANAGE_LIBRARY) || data.startsWith('ipa:rm:')) {
        return handleRemovalButton(query, context);
    }
    const fileMatch = FILE_ACTION.exec(data);
    const pageMatch = PAGE_ACTION.exec(data);
    if (
        !message ||
        !libraryAvailable(message.chat) ||
        (message.chat.type === 'private' && message.chat.id !== query.from.id) ||
        (!fileMatch && !pageMatch && data !== OPEN_LIBRARY && data !== SEARCH_LIBRARY)
    ) {
        return null;
    }
    const sender = context.senderForCallback(query);
    const api = sender.api;
    const thread = 'message_thread_id' in message ? message.message_thread_id : undefined;
    await api.answerCallbackQuery({ callback_query_id: query.id }).catch(() => undefined);
    try {
        if (data === SEARCH_LIBRARY && message.chat.type === 'private') {
            return api.sendMessage({
                chat_id: message.chat.id,
                text: SEARCH_PROMPT,
                reply_markup: { force_reply: true, input_field_placeholder: 'Tên app hoặc phiên bản' },
            });
        }
        if (fileMatch) {
            return await sendLibraryFile(sender, fileMatch[1], thread);
        }
        if (!pageMatch) {
            return await sendLibraryList(context, message.chat.id, thread);
        }
        return await api.editMessageText({
            chat_id: message.chat.id,
            message_id: message.message_id,
            ...(await libraryPage(Number(pageMatch[1]))),
        });
    } catch {
        return sender.sendPlainText('Ui, em chưa mở được kho IPA. Anh thử lại xíu nha.');
    }
}

export async function handleIpaLibrary(update: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    if (!ENV.DATABASE?.list) {
        return null;
    }
    const input = update.message;
    if (
        input?.chat.type === 'private' &&
        input.from?.id === input.chat.id &&
        input.reply_to_message?.from?.id === context.SHARE_CONTEXT.botId &&
        input.reply_to_message.text === SEARCH_PROMPT &&
        input.text &&
        !input.text.trimStart().startsWith('/')
    ) {
        return searchLibrary(context.senderForMessage(input), input.text);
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
            return sender.sendPlainText('Kho IPA đang làm khó em mất rồi. Anh thử tìm lại xíu nha.');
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
            if (groupCommand[1].toLowerCase() === 'ipa') {
                return await openIpaLibrary(message, context);
            }
            return await sender.sendRawMessage({
                chat_id: message.chat.id,
                message_thread_id: message.message_thread_id,
                text: `${ENV.CONFIG.settings.startMessage.trim() || 'Chào cả nhóm!'}\n\nMuốn em lấy IPA giúp thì bấm nút bên dưới nha 🌸 Gõ /help để xem em làm được gì nữa.`,
                reply_markup: IPA_LIBRARY_KEYBOARD,
            });
        } catch {
            return sender.sendPlainText('Ui, em chưa mở được kho IPA. Anh thử lại xíu nha.');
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
            return sender.sendPlainText('Ui, em chưa mở được kho IPA. Anh thử lại xíu nha.');
        }
    }
    return message.document ? saveFile(message, context) : null;
}
