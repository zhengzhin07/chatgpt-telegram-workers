import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { GROUP_MEMBER_HELP } from '../handler/group-management';
import { IPA_LIBRARY_KEYBOARD } from '../ipa-library';

export const TOOLKIT_BUTTON: Telegram.InlineKeyboardButton = {
    text: '📋 Các lệnh của bot',
    callback_data: 'toolkit:home',
};

export const TOOLKIT_COMMANDS = {
    getid: 'Xem ID Telegram',
    privacy: 'Xem dữ liệu bot dùng',
} as const;

export function toolkitPage(group: boolean): { text: string; reply_markup: Telegram.InlineKeyboardMarkup } {
    return {
        text: group
            ? `📋 Lệnh trong nhóm\n\n${GROUP_MEMBER_HELP}\n\nQuản trị viên dùng /quanlynhom để xem settag, xóa tin nhắn, bộ lọc, video và xử lý thành viên.`
            : [
                  '📋 Lệnh của bot',
                  '📦 /ipa — Mở kho file. /timipa <tên hoặc phiên bản> — Tìm file.',
                  '🪪 /getid — Xem ID Telegram.',
                  '💬 Nhắn riêng để trò chuyện với AI. /new mở cuộc trò chuyện mới.',
                  '🛡 Trong nhóm, dùng /quanlynhom để xem các lệnh quản trị.',
              ].join('\n\n'),
        reply_markup: {
            inline_keyboard: [
                ...(ENV.DATABASE?.list ? IPA_LIBRARY_KEYBOARD.inline_keyboard : []),
                [{ text: '🔒 Quyền riêng tư', callback_data: 'toolkit:privacy' }],
            ],
        },
    };
}
