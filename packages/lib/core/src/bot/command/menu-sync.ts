import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { createTelegramBotAPI } from '@chatgpt-telegram-workers/telegram';
import { commandsBindScope } from './index';

const MENU_LANGUAGES = ['', 'vi', 'zh'];

interface MenuReceipt {
    version: string;
    fingerprint: string;
    username: string | null;
    unverified: string[];
}

function receiptKey(): string {
    return `telegram:command-menu:${ENV.TELEGRAM_TOKEN.split(':', 1)[0]}`;
}

async function readReceipt(): Promise<MenuReceipt | null> {
    if (!ENV.DATABASE || !ENV.TELEGRAM_TOKEN) {
        return null;
    }
    try {
        const value = await ENV.DATABASE.get(receiptKey());
        return value ? (JSON.parse(value) as MenuReceipt) : null;
    } catch {
        return null;
    }
}

export async function commandMenuStatus() {
    const receipt = await readReceipt();
    if (receipt?.version !== ENV.BUILD_VERSION) {
        return { state: 'pending' };
    }
    return {
        state: receipt.unverified.length ? 'retrying' : 'verified',
        username: receipt.username,
        unverified: receipt.unverified,
    };
}

async function verifyMenu(
    api: ReturnType<typeof createTelegramBotAPI>,
    params: Telegram.SetMyCommandsParams,
): Promise<boolean> {
    try {
        const result = (await api.setMyCommands(params).then(response => response.json())) as { ok?: boolean };
        if (!result.ok) {
            return false;
        }
        const { scope, language_code, commands } = params;
        const actual = await api.getMyCommandsWithReturns({ scope, language_code });
        return (
            actual.ok &&
            actual.result.length === commands.length &&
            commands.every(
                ({ command, description }, index) =>
                    actual.result[index].command === command && actual.result[index].description === description,
            )
        );
    } catch {
        return false;
    }
}

export async function syncTelegramCommandMenus(): Promise<void> {
    const { TELEGRAM_TOKEN: token, DATABASE: database, BUILD_VERSION: version } = ENV;
    if (!token || !database) {
        return;
    }
    const menus = Object.entries(commandsBindScope());
    const digest = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify([MENU_LANGUAGES, menus])),
    );
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const receipt = await readReceipt();
    if (receipt?.version === version && receipt.fingerprint === fingerprint && !receipt.unverified.length) {
        return;
    }
    const api = createTelegramBotAPI(token);
    const bot = await api.getMeWithReturns().catch(() => null);
    const username = bot?.result?.username ?? null;
    const unverified: string[] = [];
    if (!username) {
        unverified.push('bot');
    } else {
        for (const [scope, params] of menus) {
            const verified = await Promise.all(
                MENU_LANGUAGES.map(language_code => verifyMenu(api, { ...params, language_code })),
            );
            for (const [index, ok] of verified.entries()) {
                if (!ok) {
                    unverified.push(`${scope}:${MENU_LANGUAGES[index] || 'default'}`);
                }
            }
        }
    }

    await database.put(
        receiptKey(),
        JSON.stringify({ version, fingerprint, username, unverified } satisfies MenuReceipt),
    );
}
