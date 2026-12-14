import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { IPA_LIBRARY_KEYBOARD } from '../ipa-library';
import { TOOLKIT_BUTTON } from '../toolkit/menu';

export function privateStartMessage(fallback: string): Pick<Telegram.SendMessageParams, 'text' | 'reply_markup'> {
    const text = ENV.CONFIG.settings.startMessage.trim() || fallback;
    const rows = ENV.DATABASE?.list ? IPA_LIBRARY_KEYBOARD.inline_keyboard : [];
    return { text, reply_markup: { inline_keyboard: [...rows, [TOOLKIT_BUTTON]] } };
}
