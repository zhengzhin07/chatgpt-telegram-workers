import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import { GROUP_MEMBER_HELP } from '../handler/group-management';
import { IPA_LIBRARY_KEYBOARD, IPA_SEARCH_BUTTON } from '../ipa-library';

export const TOOLKIT_BUTTON: Telegram.InlineKeyboardButton = {
    text: '🌸 Em giúp gì được nè?',
    callback_data: 'toolkit:home',
};
export const TOOLKIT_PRIVACY_ACTION = 'toolkit:privacy';

export const TOOLKIT_COMMANDS = {
    getid: 'Xem ID Telegram',
    privacy: 'Xem dữ liệu bot dùng',
} as const;

export function toolkitPage(group: boolean): { text: string; reply_markup: Telegram.InlineKeyboardMarkup } {
    return {
        text: group
            ? `📋 Em giúp gì được trong nhóm?\n\n${GROUP_MEMBER_HELP}\n\nAdmin gõ /quanlynhom để em chỉ cách gắn tag, dọn tin và quản lý thành viên nha.`
            : [
                  '🌸 Anh cần em giúp gì nè?',
                  '📦 Chạm ô bên dưới để mở kho hoặc tìm file. Anh biết tên app thì em lục kệ nhanh hơn đó, ne~',
                  '💬 Muốn tám chuyện thì cứ nhắn em. Gõ /new khi anh muốn bắt đầu lại.',
                  '🛡 Admin dùng /quanlynhom để em mở bảng quản trị.',
              ].join('\n\n'),
        reply_markup: {
            inline_keyboard: [
                ...(ENV.DATABASE?.list ? IPA_LIBRARY_KEYBOARD.inline_keyboard : []),
                ...(!group && ENV.DATABASE?.list ? [[IPA_SEARCH_BUTTON]] : []),
                [{ text: '🪪 Xem ID Telegram', callback_data: 'toolkit:getid' }],
                ...(!group ? [[{ text: '🔒 Quyền riêng tư', callback_data: TOOLKIT_PRIVACY_ACTION }]] : []),
            ],
        },
    };
}
