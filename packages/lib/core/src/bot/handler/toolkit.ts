import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { MessageSender } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat } from '../auth';
import { reportAfk, setAfk } from '../toolkit/afk';
import { TOOLKIT_COMMANDS, toolkitPage } from '../toolkit/menu';
import { readNotes, writeNote } from '../toolkit/notes';
import {
    exchange,
    fileInfo,
    handwriting,
    readImage,
    resendMedia,
    searchImages,
    searchMovies,
    sendSticker,
} from '../toolkit/tools';

const quotes = [
    'Mệt thì ngồi xuống một chút. Đường còn đó, đâu có chạy mất.',
    'Bạn có thể đi chậm. Hôm nay tiến được một bước cũng đáng tính rồi.',
    'Đừng dành cả ngày để đoán người ta nghĩ gì. Pha cho mình một ly nước trước đã.',
    'Có hôm điều tử tế nhất bạn làm được là cho mình thêm thời gian.',
    'Việc khó cứ chia nhỏ ra. Mình ngồi đây, bạn bắt đầu phần đầu thôi.',
];

const privacy = [
    '🔒 Dữ liệu khi dùng bot',
    'Telegram gửi cho bot nội dung tin nhắn và thông tin cuộc chat cần để trả lời.',
    'Khi bạn dùng AI, nội dung và ngữ cảnh hội thoại được chuyển đến nhà cung cấp mô hình đã cấu hình. Bot lưu lịch sử để nối mạch trò chuyện. Dùng /new để xóa lịch sử bot lưu cho cuộc chat hiện tại.',
    'Báo bận trong nhóm hết hạn sau 24 giờ. Ghi chú được lưu theo từng chat và có thể xóa bằng /xoaghi.',
    'Nếu nhóm dùng quản lý, bot lưu số lần cảnh cáo theo thành viên. Nhật ký thao tác quản trị hết hạn sau 7 ngày.',
    'Các lệnh tra ảnh, phim và tỷ giá gửi từ khóa hoặc mã tiền tệ đến nguồn tra cứu được ghi trong kết quả.',
].join('\n\n');

function sendId(sender: MessageSender, actor: Telegram.User | undefined, chatId: number, target?: Telegram.Message) {
    const output = ['🪪 Thông tin Telegram', `ID cuộc chat: ${chatId}`];
    if (actor) {
        output.push(`ID của bạn: ${actor.id}`);
    }
    if (target?.sender_chat) {
        output.push(`ID kênh hoặc nhóm được trả lời: ${target.sender_chat.id}`);
    } else if (target?.from) {
        output.push(`ID người được trả lời: ${target.from.id}`);
    }
    if (target) {
        output.push(`ID tin nhắn được trả lời: ${target.message_id}`);
    }
    return sender.sendPlainText(output.join('\n'));
}

function game(sender: MessageSender, choice: string) {
    const names = ['búa', 'kéo', 'bao'];
    const player = ['bua', 'keo', 'bao'].indexOf(choice.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase());
    if (player === -1) {
        return sender.sendPlainText('Chọn một nước nhé. Gõ /oantuti bua, /oantuti keo hoặc /oantuti bao.');
    }
    const bot = Math.floor(Math.random() * names.length);
    const outcome =
        player === bot
            ? 'Hòa rồi. Thêm ván nữa không?'
            : (player + 1) % 3 === bot
              ? 'Bạn thắng. Khá lắm 😌'
              : 'Mình thắng ván này. Bạn phục thù đi.';
    return sender.sendPlainText(`Bạn chọn ${names[player]}. Mình chọn ${names[bot]}.\n${outcome}`);
}

async function roll(sender: MessageSender, emoji: '🎲' | '🎯') {
    const response = await sender.api.sendDice({ chat_id: sender.context.chat_id, emoji });
    return response.ok ? response : sender.sendPlainText('Telegram chưa tung được lượt này. Thử lại nhé.');
}

function compatibility(sender: MessageSender, message: Telegram.Message) {
    const first = message.from;
    const second = message.reply_to_message?.from;
    if (!first || !second || first.id === second.id || second.is_bot || message.reply_to_message?.sender_chat) {
        return sender.sendPlainText('Trả lời tin nhắn của một người khác bằng /hopnhau để chấm điểm cho vui.');
    }
    const score = (((first.id % 51) + (second.id % 51)) % 51) + 50;
    return sender.sendPlainText(
        `💕 ${first.first_name} và ${second.first_name} hợp nhau ${score}% trong trò này. Mình chấm cho vui thôi nha.`,
    );
}

function donate(sender: MessageSender) {
    const { donateMomoUrl, donatePayPalUrl } = ENV.CONFIG.settings;
    const buttons: Telegram.InlineKeyboardButton[] = [];
    for (const [name, raw, domains] of [
        ['MoMo', donateMomoUrl, ['momo.vn', 'momo.com.vn']],
        ['PayPal', donatePayPalUrl, ['paypal.com', 'paypal.me']],
    ] as const) {
        const url = URL.parse(raw);
        if (
            url?.protocol === 'https:' &&
            !url.username &&
            !url.password &&
            domains.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))
        ) {
            buttons.push({ text: name, url: url.href });
        }
    }
    return buttons.length
        ? sender.sendRawMessage({
              chat_id: sender.context.chat_id,
              text: '☕ Cảm ơn bạn đã nghĩ đến mình. Chọn một cách ủng hộ chủ bot bên dưới nếu bạn thích nhé.',
              reply_markup: { inline_keyboard: [buttons] },
          })
        : sender.sendPlainText('☕ Chủ bot chưa để lại link ủng hộ. Bạn ghé trò chuyện là mình vui rồi.');
}

async function postToChannel(sender: MessageSender, message: Telegram.Message, args: string) {
    if (message.chat.type !== 'private' || !ENV.ADMIN_ID || String(message.from?.id) !== ENV.ADMIN_ID) {
        return sender.sendPlainText('Chủ bot dùng /dangkenh trong chat riêng.');
    }
    const match = /^(@[a-z0-9_]{5,32})\s+([\s\S]{1,4096})$/i.exec(args);
    if (!match) {
        return sender.sendPlainText('Dùng /dangkenh @tenkenh nội dung. Chủ bot và bot cần quyền đăng trong kênh đó.');
    }
    const { result: channel } = await sender.api.getChatWithReturns({ chat_id: match[1] });
    if (channel?.type !== 'channel') {
        return sender.sendPlainText('Mình chưa tìm thấy kênh Telegram này.');
    }
    const { result: role } = await sender.api.getChatMemberWithReturns({
        chat_id: channel.id,
        user_id: message.from!.id,
    });
    if (role?.status !== 'creator' && !(role?.status === 'administrator' && role.can_post_messages)) {
        return sender.sendPlainText('Tài khoản của bạn cần quyền đăng bài trong kênh này.');
    }
    const result = await sender.api.sendMessage({ chat_id: channel.id, text: match[2] });
    return sender.sendPlainText(
        result.ok ? `Đã đăng vào ${match[1]}.` : 'Telegram chưa cho bot đăng bài vào kênh này.',
    );
}

async function toolkitCallback(query: Telegram.CallbackQuery, context: WorkerContext): Promise<Response | null> {
    const data = query.data;
    const chat = query.message?.chat;
    if (
        !data?.startsWith('toolkit:') ||
        !query.message ||
        !chat ||
        (chat.type !== 'private' && !isGroupChat(chat.type))
    ) {
        return null;
    }
    const sender = MessageSender.fromCallbackQuery(context.SHARE_CONTEXT.botToken, query);
    await sender.api.answerCallbackQuery({ callback_query_id: query.id }).catch(() => undefined);
    const action = data.slice('toolkit:'.length);
    const page = toolkitPage(action);
    if (page?.reply_markup) {
        return sender.api.editMessageText({ chat_id: chat.id, message_id: query.message.message_id, ...page });
    }
    switch (action) {
        case 'id':
            return sendId(sender, query.from, chat.id);
        case 'dice':
            return roll(sender, '🎲');
        case 'dart':
            return roll(sender, '🎯');
        case 'quote':
            return sender.sendPlainText(quotes[Math.floor(Math.random() * quotes.length)]);
        case 'listnotes':
            return readNotes(sender, context, chat.id);
        case 'privacy':
            return sender.sendPlainText(privacy);
        case 'donate':
            return donate(sender);
        default:
            return new Response(null);
    }
}

export async function handleToolkit(update: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    if (update.callback_query?.data?.startsWith('toolkit:')) {
        try {
            return await toolkitCallback(update.callback_query, context);
        } catch {
            return MessageSender.fromUpdate(context.SHARE_CONTEXT.botToken, update).sendPlainText(
                'Tiện ích chưa mở được. Bạn thử lại nhé.',
            );
        }
    }
    const message = update.message;
    if (!message || (message.chat.type !== 'private' && !isGroupChat(message.chat.type))) {
        return null;
    }
    const match = /^\/([a-z0-9_]+)(?:@([a-z0-9_]+))?(?:\s+([\s\S]*))?$/i.exec(
        (message.text || message.caption || '').trim(),
    );
    const command = match?.[1].toLowerCase();
    const args = match?.[3]?.trim() || '';
    const menuLink = command === 'start' && args === 'menu' && message.chat.type === 'private';
    if (!menuLink && command !== 'dangkenh' && (!command || !Object.hasOwn(TOOLKIT_COMMANDS, command))) {
        if (isGroupChat(message.chat.type) && message.text && !message.text.startsWith('/')) {
            const sender = MessageSender.fromMessage(context.SHARE_CONTEXT.botToken, message);
            await reportAfk(sender, context, message).catch(() => undefined);
        }
        return null;
    }
    const sender = MessageSender.fromMessage(context.SHARE_CONTEXT.botToken, message);
    try {
        if (match?.[2]) {
            const identity = await sender.api.getMeWithReturns();
            if (identity.result?.username?.toLowerCase() !== match[2].toLowerCase()) {
                return new Response(null);
            }
        }
        switch (menuLink ? 'tienich' : command) {
            case 'tienich':
                return sender.sendRawMessage({
                    chat_id: message.chat.id,
                    message_thread_id: message.message_thread_id,
                    ...toolkitPage('home')!,
                });
            case 'getid':
                return sendId(sender, message.from, message.chat.id, message.reply_to_message);
            case 'ghichu':
                return readNotes(sender, context, message.chat.id, args);
            case 'luughi':
            case 'xoaghi':
                return writeNote(sender, context, message, args, command === 'xoaghi');
            case 'afk':
            case 'online':
                return setAfk(sender, context, message, command === 'online' ? null : args);
            case 'xucxac':
                return roll(sender, '🎲');
            case 'phi_tieu':
                return roll(sender, '🎯');
            case 'oantuti':
                return game(sender, args);
            case 'cauhay':
                return sender.sendPlainText(quotes[Math.floor(Math.random() * quotes.length)]);
            case 'hopnhau':
                return compatibility(sender, message);
            case 'privacy':
                return sender.sendPlainText(privacy);
            case 'donate':
                return donate(sender);
            case 'fileinfo':
                return fileInfo(sender, message);
            case 'taive':
                return await resendMedia(sender, message);
            case 'sticker':
                return await sendSticker(sender, message, context);
            case 'ocr':
                return await readImage(sender, message, context);
            case 'tien':
                return await exchange(sender, args);
            case 'timanh':
                return await searchImages(sender, args);
            case 'timphim':
                return await searchMovies(sender, args);
            case 'viettay':
                return await handwriting(sender, message, args);
            case 'dangkenh':
                return await postToChannel(sender, message, args);
            default:
                return null;
        }
    } catch {
        return sender.sendPlainText('Mình chưa dùng được tiện ích này lúc này. Bạn thử lại nhé.');
    }
}
