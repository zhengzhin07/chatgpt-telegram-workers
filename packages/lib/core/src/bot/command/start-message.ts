import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { isOwnerPrivateChat } from '../auth';
import { GROUP_PANEL_BUTTON } from '../group-panel-button';
import { IPA_LIBRARY_KEYBOARD, IPA_REMOVE_BUTTON, IPA_SEARCH_BUTTON } from '../ipa-library';
import { TOOLKIT_BUTTON } from '../toolkit/menu';

export function privateStartMessage(
    fallback: string,
    message?: Telegram.Message,
): Pick<Telegram.SendMessageParams, 'text' | 'reply_markup'> {
    const text = ENV.CONFIG.settings.startMessage.trim() || fallback;
    const rows = ENV.DATABASE?.list ? [...IPA_LIBRARY_KEYBOARD.inline_keyboard, [IPA_SEARCH_BUTTON]] : [];
    const adminRows =
        ENV.DATABASE?.list && message && isOwnerPrivateChat(message.chat, message.from)
            ? [[IPA_REMOVE_BUTTON], [GROUP_PANEL_BUTTON]]
            : [];
    return { text, reply_markup: { inline_keyboard: [...rows, ...adminRows, [TOOLKIT_BUTTON]] } };
}
