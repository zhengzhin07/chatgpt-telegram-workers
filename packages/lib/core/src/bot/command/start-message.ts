import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { IPA_LIBRARY_KEYBOARD } from '../ipa-library';

export function privateStartMessage(fallback: string): Pick<Telegram.SendMessageParams, 'text' | 'reply_markup'> {
    const text = ENV.CONFIG.settings.startMessage.trim() || fallback;
    return ENV.DATABASE.list ? { text, reply_markup: IPA_LIBRARY_KEYBOARD } : { text };
}
