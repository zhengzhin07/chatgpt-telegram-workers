import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from '../context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { MessageSender } from '@chatgpt-telegram-workers/telegram';
import { isGroupChat } from '../auth';
import { reportAfk, setAfk } from '../toolkit/afk';
import { QUOTES } from '../toolkit/content';
import { inspectIosApp, inspectIosLink, recentIosReleases, searchIosApps } from '../toolkit/ios';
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

async function donate(sender: MessageSender) {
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
    if (buttons.length) {
        return sender.sendRawMessage({
            chat_id: sender.context.chat_id,
            text: '☕ Cảm ơn bạn đã nghĩ đến mình. Chọn một cách ủng hộ chủ bot bên dưới nếu bạn thích nhé.',
            reply_markup: { inline_keyboard: [buttons] },
        });
    }
    const identity = await sender.api.getMeWithReturns().catch(() => null);
    const name = identity?.result?.username;
    const rows: Telegram.InlineKeyboardButton[][] = [];
    if (name && /^[a-z0-9_]{5,32}$/i.test(name)) {
        const share = new URL('https://t.me/share/url');
        share.searchParams.set('url', `https://t.me/${name}`);
        share.searchParams.set('text', 'Có bot này giúp tra phim, giữ ghi chú và có đố vui. Bạn thử nhé.');
        rows.push([{ text: '💌 Chia sẻ bot với bạn bè', url: share.href }]);
    }
    rows.push([{ text: '‹ Về mục Dữ liệu · Ủng hộ', callback_data: 'toolkit:about' }]);
    return sender.sendRawMessage({
        chat_id: sender.context.chat_id,
        text: '🤍 Một cách ủng hộ mình là giới thiệu bot cho người bạn có thể cần. Chọn người nhận trên Telegram rồi gửi nếu bạn muốn nhé.',
        reply_markup: { inline_keyboard: rows },
    });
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
            return sender.sendPlainText(QUOTES[Math.floor(Math.random() * QUOTES.length)]);
        case 'lotus':
            return searchImages(sender, 'hoa sen');
        case 'ios_widget_apps':
            return searchIosApps(sender, 'Widgetsmith');
        case 'ios_video_apps':
            return searchIosApps(sender, 'CapCut');
        case 'ios_photo_apps':
            return searchIosApps(sender, 'Lightroom');
        case 'ios_releases':
            return recentIosReleases(sender);
        case 'ios_link_example':
            return inspectIosLink(sender, 'https://apps.apple.com/vn/app/id1523682319?utm_source=telegram');
        case 'rate_usd':
            return exchange(sender, '10 USD VND');
        case 'rate_jpy':
            return exchange(sender, '1000 JPY VND');
        case 'rate_eur':
            return exchange(sender, '10 EUR VND');
        case 'sample_card':
            return handwriting(
                sender,
                {
                    chat,
                    message_thread_id:
                        'message_thread_id' in query.message ? query.message.message_thread_id : undefined,
                },
                'Hôm nay cứ làm một việc nhỏ cho mình trước đã. Một ly nước cũng tính nhé.',
            );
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

function sendToolkitPage(sender: MessageSender, message: Telegram.Message, section: string) {
    return sender.sendRawMessage({
        chat_id: message.chat.id,
        message_thread_id: message.message_thread_id,
        ...toolkitPage(section)!,
    });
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
                return sendToolkitPage(sender, message, 'home');
            case 'ios':
                return sendToolkitPage(sender, message, 'ios_lab');
            case 'appvn':
                return args ? await searchIosApps(sender, args) : sendToolkitPage(sender, message, 'ios_apps');
            case 'checkapp':
                return await inspectIosApp(sender, args);
            case 'iosmoi':
                return await recentIosReleases(sender);
            case 'linkios':
                return args ? await inspectIosLink(sender, args) : sendToolkitPage(sender, message, 'ios_links');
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
                return sender.sendPlainText(QUOTES[Math.floor(Math.random() * QUOTES.length)]);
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
                return args ? await exchange(sender, args) : sendToolkitPage(sender, message, 'rates');
            case 'timanh':
                return args ? await searchImages(sender, args) : sendToolkitPage(sender, message, 'photos');
            case 'timphim':
                return args ? await searchMovies(sender, args) : sendToolkitPage(sender, message, 'films');
            case 'viettay':
                return args
                    ? await handwriting(sender, message, args)
                    : sendToolkitPage(sender, message, 'media_examples');
            case 'dangkenh':
                return await postToChannel(sender, message, args);
            default:
                return null;
        }
    } catch {
        return sender.sendPlainText('Mình chưa dùng được tiện ích này lúc này. Bạn thử lại nhé.');
    }
}
