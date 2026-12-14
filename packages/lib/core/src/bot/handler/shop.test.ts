import type { KVNamespaceBinding } from '@chatgpt-telegram-workers/config';
import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleUpdate } from './index';

const TOKEN = '123:TEST';
const ADMIN = 1001;
const BUYER = 1002;

interface Entry {
    value: string;
    metadata?: unknown;
}

function setup(allowAllUsers = false) {
    const entries = new Map<string, Entry>([
        ['config:global', { value: JSON.stringify({ settings: { allowAllUsers, safeMode: false } }) }],
    ]);
    const database: KVNamespaceBinding = {
        async get(key) {
            return entries.get(key)?.value ?? null;
        },
        async put(key, value, options) {
            entries.set(key, { value, metadata: options?.metadata });
        },
        async delete(key) {
            entries.delete(key);
        },
        async list({ prefix }) {
            const keys = [...entries]
                .filter(([key]) => key.startsWith(prefix))
                .map(([name, entry]) => ({ name, ...entry }));
            return { keys, list_complete: true };
        },
    };
    ENV.merge({ TELEGRAM_TOKEN: TOKEN, ADMIN_ID: ADMIN, DATABASE: database });
    const sent: Telegram.SendMessageParams[] = [];
    let blockAdmin = false;
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init: RequestInit) => {
            expect(url.endsWith('/sendMessage')).toBe(true);
            const payload = JSON.parse(String(init.body)) as Telegram.SendMessageParams;
            sent.push(payload);
            if (blockAdmin && payload.chat_id === ADMIN) {
                return Response.json({ ok: false }, { status: 403 });
            }
            return Response.json({ ok: true, result: { message_id: 1 } });
        }),
    );
    let nextId = 1;
    return {
        sent,
        blockAdmin: () => {
            blockAdmin = true;
        },
        async message(text: string, userId: number, messageId = nextId++) {
            await ENV.loadConfig(true);
            return handleUpdate(TOKEN, {
                update_id: messageId,
                message: {
                    message_id: messageId,
                    date: 1700000000,
                    chat: { id: userId, type: 'private', first_name: 'Khách' },
                    from: { id: userId, is_bot: false, first_name: 'Khách' },
                    text,
                },
            });
        },
    };
}

afterEach(() => vi.unstubAllGlobals());

describe('Telegram storefront', () => {
    it('greets administrators and new customers with the same configurable private start message', async () => {
        const bot = setup();
        const greeting = 'Mình là vợ zhengzhin, mình có thể giúp gì cho bạn 🥰';
        await bot.message('/start', ADMIN);
        expect(bot.sent.at(-1)?.text).toMatch(greeting);
        await bot.message('/start sanpham', BUYER);
        expect(bot.sent.at(-1)?.text).toMatch(greeting);
        await bot.message('/setenv settings.startMessage=Chào mừng bạn!', ADMIN);
        await bot.message('/start', BUYER);
        expect(bot.sent.at(-1)?.text).toContain('Chào mừng bạn!');
        expect(bot.sent.at(-1)?.text).toContain('/sanpham');
        await bot.message('/new', ADMIN);
        expect(bot.sent.at(-1)?.text).toBe('Đã bắt đầu cuộc trò chuyện mới.');
    });

    it('accepts zero-priced products with the Vietnamese currency suffix', async () => {
        const bot = setup();
        await bot.message('/themsp 1  |   App_demo_2.0  |  0đ', ADMIN);
        expect(bot.sent.at(-1)?.text).toContain('Đã lưu 1 — App_demo_2.0 — 0 ₫');
        await bot.message('/sanpham', BUYER);
        expect(bot.sent.at(-1)?.text).toContain('1 — App_demo_2.0 — 0 ₫');
        await bot.message('/dat 1', BUYER);
        expect(bot.sent.at(-2)).toMatchObject({ chat_id: ADMIN, text: expect.stringContaining('Giá 0 ₫') });
    });

    it('lists, updates and hides items and sends one notification per buyer message', async () => {
        const bot = setup();
        await bot.message('/start', BUYER);
        expect(bot.sent.at(-1)?.text).toContain('/sanpham');
        await bot.message('/sanpham', BUYER);
        expect(bot.sent.at(-1)?.text).toContain('chưa có sản phẩm');
        await bot.message('/themsp APP1 | File App | 50000', ADMIN);
        await bot.message('/themsp APP1 | File App | 60000', ADMIN);
        await bot.message('/sanpham', BUYER);
        expect(bot.sent.at(-1)?.text).toContain('app1 — File App — 60.000 ₫');
        await bot.message('/dat APP1', BUYER, 80);
        expect(bot.sent.at(-2)).toMatchObject({ chat_id: ADMIN, text: expect.stringContaining('60.000 ₫') });
        expect(bot.sent.at(-1)).toMatchObject({ chat_id: BUYER, text: expect.stringContaining('Đã gửi yêu cầu') });
        await bot.message('/dat APP1', BUYER, 80);
        expect(bot.sent.filter(entry => entry.text.startsWith('Yêu cầu mua'))).toHaveLength(1);
        await bot.message('/ansp app1', ADMIN);
        await bot.message('/dat app1', BUYER);
        expect(bot.sent.at(-1)?.text).toContain('Mã này hiện không có');
        await bot.message('Chào bot', BUYER);
        expect(bot.sent.at(-1)?.text).toContain('white list');
    });

    it('protects prices from non-admins and reports notification failures to the buyer', async () => {
        const bot = setup(true);
        await bot.message('/themsp code | File App | 1000', BUYER);
        expect(bot.sent.at(-1)?.text).toContain('dành cho quản trị viên');
        await bot.message('/themsp code | File App | 50000', ADMIN);
        bot.blockAdmin();
        await bot.message('/dat code', BUYER);
        expect(bot.sent.at(-1)).toMatchObject({
            chat_id: BUYER,
            text: expect.stringContaining('Chưa gửi được đơn'),
        });
    });
});
