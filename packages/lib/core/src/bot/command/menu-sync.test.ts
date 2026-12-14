import { cloneDefaultConfig, ENV } from '@chatgpt-telegram-workers/config';
import { expect, it, vi } from 'vitest';
import { commandMenuStatus, syncTelegramCommandMenus } from './menu-sync';

it('refreshes stale localized slash menus and reports success only after Telegram returns the new list', async () => {
    const original = { token: ENV.TELEGRAM_TOKEN, admin: ENV.ADMIN_ID, config: ENV.CONFIG, database: ENV.DATABASE };
    const values = new Map<string, string>();
    const menus = new Map<string, { command: string; description: string }[]>();
    ENV.TELEGRAM_TOKEN = '123:TEST';
    ENV.ADMIN_ID = '456';
    ENV.CONFIG = cloneDefaultConfig();
    ENV.DATABASE = {
        get: async key => values.get(key),
        put: async (key, value) => {
            values.set(key, value);
        },
        delete: async key => {
            values.delete(key);
        },
        list: async () => ({ keys: [], list_complete: true }),
    };
    const oldMenu = [{ command: 'new', description: '开始新的对话' }];
    const oldScope = 'chat:456:zh';
    menus.set(oldScope, oldMenu);
    let acceptLocalizedMenu = false;
    const fetch = vi.fn(async (url: string, request: RequestInit) => {
        const method = url.split('/').at(-1);
        if (method === 'getMe') {
            return Response.json({ ok: true, result: { username: 'verified_bot' } });
        }
        const { scope, language_code, commands } = JSON.parse(String(request.body));
        const key = `${scope.type}:${scope.chat_id ?? ''}:${language_code}`;
        if (method === 'setMyCommands') {
            if (key !== oldScope || acceptLocalizedMenu) {
                menus.set(key, commands);
            }
            return Response.json({ ok: true, result: true });
        }
        return Response.json({ ok: true, result: menus.get(key) ?? [] });
    });
    vi.stubGlobal('fetch', fetch);

    try {
        await expect(commandMenuStatus()).resolves.toEqual({ state: 'pending' });
        await syncTelegramCommandMenus();
        await expect(commandMenuStatus()).resolves.toMatchObject({ state: 'retrying', unverified: ['owner:zh'] });

        acceptLocalizedMenu = true;
        await syncTelegramCommandMenus();
        expect(menus.get(oldScope)?.[0]).toEqual({ command: 'ipa', description: 'Mở danh sách file IPA' });
        expect(menus.get('all_private_chats::vi')?.[0]?.command).toBe('ipa');
        await expect(commandMenuStatus()).resolves.toEqual({
            state: 'verified',
            username: 'verified_bot',
            unverified: [],
        });

        const lastCallCount = fetch.mock.calls.length;
        await syncTelegramCommandMenus();
        expect(fetch.mock.calls).toHaveLength(lastCallCount);
    } finally {
        ENV.TELEGRAM_TOKEN = original.token;
        ENV.ADMIN_ID = original.admin;
        ENV.CONFIG = original.config;
        ENV.DATABASE = original.database;
        vi.unstubAllGlobals();
    }
});
