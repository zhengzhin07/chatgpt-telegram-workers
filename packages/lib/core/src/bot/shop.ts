import type * as Telegram from 'telegram-bot-api-types';
import type { WorkerContext } from './context';
import { ENV } from '@chatgpt-telegram-workers/config';
import { MessageSender } from '@chatgpt-telegram-workers/telegram';
import { IPA_LIBRARY_KEYBOARD } from './ipa-library';

const PRODUCT_PREFIX = 'shop:product:';
const PRODUCT_CODE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const PRICE = /^(0|[1-9][0-9]{0,8})(?:\s*[đ₫])?$/i;
const vietnameseNumber = new Intl.NumberFormat('vi-VN');

interface Product {
    code: string;
    name: string;
    price: number;
}

export const SHOP_HELP = '/sanpham — Xem sản phẩm và giá\n/dat <mã> — Gửi yêu cầu mua';
export const SHOP_ADMIN_HELP = '/themsp <mã> | <tên> | <giá> — Thêm hoặc sửa sản phẩm\n/ansp <mã> — Ẩn sản phẩm';

export function privateStartMessage(fallback: string): Pick<Telegram.SendMessageParams, 'text' | 'reply_markup'> {
    const greeting = ENV.CONFIG.settings.startMessage.trim() || fallback;
    return ENV.DATABASE.list
        ? { text: `${greeting}\n\n${SHOP_HELP}`, reply_markup: IPA_LIBRARY_KEYBOARD }
        : { text: greeting };
}

function commandName(text: string): string {
    return text.trim().split(/\s+/, 1)[0] || '';
}

export function isPublicShopCommand(text: string): boolean {
    const command = commandName(text);
    return command === '/sanpham' || command === '/dat';
}

function priceText(price: number): string {
    return `${vietnameseNumber.format(price)} ₫`;
}

async function listProducts(sender: MessageSender): Promise<Response> {
    const database = ENV.DATABASE;
    const rows: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await database.list!({ prefix: PRODUCT_PREFIX, cursor });
        for (const key of page.keys) {
            if (key.metadata) {
                const product = key.metadata as Product;
                rows.push(`${product.code} — ${product.name} — ${priceText(product.price)}`);
            }
        }
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    if (rows.length === 0) {
        return sender.sendPlainText('Cửa hàng chưa có sản phẩm đang bán.');
    }
    return sender.sendPlainText(`Sản phẩm đang bán\n\n${rows.join('\n')}\n\nGõ /dat <mã> để gửi yêu cầu mua.`);
}

async function saveProduct(args: string, sender: MessageSender): Promise<Response> {
    const parts = args.split('|').map(part => part.trim());
    const [rawCode = '', name = '', rawPrice = ''] = parts;
    const code = rawCode.toLowerCase();
    const price = PRICE.exec(rawPrice)?.[1];
    if (
        parts.length !== 3 ||
        !PRODUCT_CODE.test(code) ||
        !name ||
        name.length > 100 ||
        /[\r\n]/.test(name) ||
        price === undefined
    ) {
        return sender.sendPlainText(
            'Dùng /themsp <mã> | <tên> | <giá>. Mã tối đa 24 ký tự gồm chữ, số, dấu gạch ngang hoặc gạch dưới. Ví dụ giá 50000 hoặc 0đ nếu miễn phí.',
        );
    }
    const product: Product = { code, name, price: Number(price) };
    await ENV.DATABASE.put(`${PRODUCT_PREFIX}${code}`, JSON.stringify(product), { metadata: product });
    return sender.sendPlainText(`Đã lưu ${code} — ${name} — ${priceText(product.price)}.`);
}

async function hideProduct(args: string, sender: MessageSender): Promise<Response> {
    const code = args.toLowerCase();
    if (!PRODUCT_CODE.test(code)) {
        return sender.sendPlainText('Dùng /ansp <mã>.');
    }
    await ENV.DATABASE.delete(`${PRODUCT_PREFIX}${code}`);
    return sender.sendPlainText(`Đã ẩn sản phẩm ${code}.`);
}

async function sendOrder(args: string, message: Telegram.Message, sender: MessageSender): Promise<Response> {
    const code = args.toLowerCase();
    if (!PRODUCT_CODE.test(code)) {
        return sender.sendPlainText('Dùng /dat <mã>. Gõ /sanpham để xem mã sản phẩm.');
    }
    const buyer = message.from;
    if (!buyer || !/^[1-9][0-9]*$/.test(ENV.ADMIN_ID)) {
        return sender.sendPlainText('Cửa hàng chưa sẵn sàng nhận đơn. Bạn thử lại sau nhé.');
    }
    const orderId = `${buyer.id}-${message.message_id}`;
    const orderKey = `shop:sent-order:${orderId}`;
    if (await ENV.DATABASE.get(orderKey)) {
        return sender.sendPlainText(`Yêu cầu #${orderId} đã được gửi tới cửa hàng.`);
    }
    const data = await ENV.DATABASE.get(`${PRODUCT_PREFIX}${code}`);
    if (!data) {
        return sender.sendPlainText('Mã này hiện không có trong danh sách. Gõ /sanpham để xem sản phẩm đang bán.');
    }
    const product = JSON.parse(data) as Product;
    const buyerName = [buyer.first_name, buyer.last_name].filter(Boolean).join(' ');
    const username = buyer.username ? ` (@${buyer.username})` : '';
    const response = await sender.sendRawMessage({
        chat_id: Number(ENV.ADMIN_ID),
        text: [
            `Yêu cầu mua #${orderId}`,
            `Sản phẩm ${product.code} — ${product.name}`,
            `Giá ${priceText(product.price)}`,
            `Khách ${buyerName}${username}`,
        ].join('\n'),
        reply_markup: {
            inline_keyboard: [[{ text: 'Liên hệ khách', url: `tg://user?id=${buyer.id}` }]],
        },
    });
    if (!response.ok) {
        return sender.sendPlainText('Chưa gửi được đơn tới cửa hàng. Bạn thử lại sau nhé.');
    }
    try {
        await ENV.DATABASE.put(orderKey, '1', { expirationTtl: 86400 });
    } catch {
        // Telegram has accepted the notification, so the buyer still needs an acknowledgement.
        console.warn('Could not record the shop notification');
    }
    return sender.sendPlainText(`Đã gửi yêu cầu #${orderId} mua ${product.name} tới cửa hàng. Vui lòng chờ xác nhận.`);
}

export async function handleShopCommand(message: Telegram.Message, context: WorkerContext): Promise<Response | null> {
    if (message.chat.type !== 'private' || !ENV.DATABASE.list || !message.text) {
        return null;
    }
    const text = message.text.trim();
    const command = commandName(text);
    const isAdminCommand = command === '/themsp' || command === '/ansp';
    if (!isAdminCommand && !isPublicShopCommand(text)) {
        return null;
    }
    const sender = MessageSender.fromMessage(context.SHARE_CONTEXT.botToken, message);
    if (isAdminCommand && String(message.from?.id) !== ENV.ADMIN_ID) {
        return sender.sendPlainText('Lệnh này dành cho quản trị viên.');
    }
    const args = text.slice(command.length).trim();
    try {
        switch (command) {
            case '/sanpham':
                return await listProducts(sender);
            case '/dat':
                return await sendOrder(args, message, sender);
            case '/themsp':
                return await saveProduct(args, sender);
            case '/ansp':
                return await hideProduct(args, sender);
            default:
                return null;
        }
    } catch {
        return sender.sendPlainText('Cửa hàng đang gặp lỗi tạm thời. Bạn thử lại sau nhé.');
    }
}
