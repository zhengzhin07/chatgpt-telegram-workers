import type * as Telegram from 'telegram-bot-api-types';
import type { ToolkitPageContent } from './content';
import { GROUP_MANAGEMENT_HELP } from '../handler/group-management';
import { CONTENT_PAGES, puzzlePage } from './content';

export const TOOLKIT_BUTTON: Telegram.InlineKeyboardButton = {
    text: '🧩 Tiện ích của mình',
    callback_data: 'toolkit:home',
};

export const TOOLKIT_COMMANDS = {
    tienich: 'Mở menu tiện ích',
    ios: 'Mở Góc iPhone',
    appvn: 'Tìm app chính thức tại App Store Việt Nam',
    checkapp: 'Xem phiên bản và iOS tối thiểu từ link App Store',
    iosmoi: 'Xem iOS và iPadOS mới từ Apple',
    linkios: 'Xem tên miền và dọn tham số theo dõi khỏi link',
    getid: 'Xem ID Telegram của bạn hoặc của tin nhắn được trả lời',
    ghichu: 'Xem danh sách hoặc đọc một ghi chú',
    luughi: 'Lưu ghi chú theo tên',
    xoaghi: 'Xóa một ghi chú',
    afk: 'Báo bận trong nhóm',
    online: 'Tắt trạng thái báo bận',
    xucxac: 'Gieo xúc xắc',
    phi_tieu: 'Ném phi tiêu',
    oantuti: 'Đấu oẳn tù tì với bot',
    cauhay: 'Nhận một câu nhắn ngắn',
    hopnhau: 'Chấm độ hợp nhau cho vui',
    ocr: 'Đọc chữ trong ảnh được trả lời',
    fileinfo: 'Xem thông tin tệp trong tin nhắn được trả lời',
    taive: 'Gửi lại tệp hoặc video được trả lời',
    sticker: 'Gửi lại nhãn dán hoặc tạo từ tệp PNG/WebP',
    tien: 'Đổi tiền theo tỷ giá tham khảo',
    timanh: 'Tìm ảnh trên Wikimedia Commons',
    timphim: 'Tìm thông tin phim trên Wikidata',
    viettay: 'Tạo tấm thiệp chữ viết tay dạng SVG',
    privacy: 'Xem dữ liệu bot dùng và cách xóa lịch sử AI',
    donate: 'Xem cách ủng hộ chủ bot',
} as const;

const sections: Readonly<Record<string, ToolkitPageContent>> = {
    home: {
        text: '🧩 Hôm nay bạn muốn mình giúp gì?',
        rows: [
            [['📱 Góc iPhone', 'ios_lab']],
            [
                ['📎 Công cụ', 'tools'],
                ['🎲 Giải trí', 'games'],
            ],
            [
                ['📒 Ghi chú · AFK', 'notes'],
                ['🛡 Quản lý nhóm', 'group'],
            ],
            [
                ['💬 Trợ lý AI', 'ai'],
                ['🔒 Dữ liệu · Ủng hộ', 'about'],
            ],
        ],
    },
    tools: {
        text: [
            '📎 Công cụ',
            'Mở một bộ ảnh, chọn phim cho tối nay hoặc đổi thử 10 USD. Nếu có ảnh hay tệp muốn xử lý, mở mục Hướng dẫn media.',
        ].join('\n\n'),
        rows: [
            [
                ['🖼 Ảnh Việt Nam', 'photos'],
                ['🎬 Anime gợi ý', 'films'],
            ],
            [
                ['💱 Tỷ giá hôm nay', 'rates'],
                ['📎 Hướng dẫn media', 'media_examples'],
            ],
            [
                ['🍏 Nguồn app iOS', 'ios'],
                ['🪪 ID của mình', 'id'],
            ],
        ],
    },
    games: {
        text: [
            '🎲 Nghỉ một nhịp với mình nhé.',
            '/oantuti keo — Đấu với mình. Bạn cũng có thể chọn bua hoặc bao.',
            '/hopnhau — Trả lời tin nhắn của một người để chấm điểm vui.',
        ].join('\n'),
        rows: [
            [
                ['🎲 Xúc xắc', 'dice'],
                ['🎯 Phi tiêu', 'dart'],
            ],
            [
                ['🧠 Đố vui', 'quiz'],
                ['🌿 Một câu hay', 'quote'],
            ],
        ],
    },
    notes: {
        text: [
            '📒 Lưu lại việc cần nhớ',
            '/ghichu — Xem danh sách ghi chú.',
            '/ghichu lich — Đọc ghi chú tên lich.',
            '/luughi lich | Họp lúc 20h — Lưu ghi chú.',
            '/xoaghi lich — Xóa ghi chú.',
            '\nTrong nhóm, dùng /afk [lý do] để báo bận và /online để tắt. Khi bạn nhắn chuyện lại, AFK cũng tự tắt.',
        ].join('\n'),
        rows: [
            [['📒 Xem ghi chú', 'listnotes']],
            [
                ['📋 Mẫu ghi chú', 'note_examples'],
                ['🌙 Báo bận mẫu', 'afk_example'],
            ],
        ],
    },
    group: {
        text: `🛡 Quản lý nhóm\n\n${GROUP_MANAGEMENT_HELP}`,
        rows: [
            [
                ['📌 Mẫu nội quy', 'rules_example'],
                ['👋 Mẫu lời chào', 'welcome_example'],
            ],
        ],
    },
    ai: {
        text: [
            '💬 Trợ lý AI',
            'Nhắn cho mình ở chat riêng. Trong nhóm, gọi @bot hoặc trả lời tin nhắn của mình.',
            '/new — Bắt đầu cuộc trò chuyện mới.',
            '/redo — Tạo lại câu trả lời gần nhất.',
            '/img mô tả — Tạo ảnh nếu bot đã cấu hình mô hình ảnh.',
            '/models — Xem mô hình AI.',
        ].join('\n'),
        rows: [[['💡 Mẫu câu hỏi AI', 'prompts']]],
    },
    about: {
        text: '🔒 Xem dữ liệu bot dùng hoặc gửi một ly cà phê cho chủ bot.',
        rows: [
            [
                ['🔒 Quyền riêng tư', 'privacy'],
                ['☕ Ủng hộ', 'donate'],
            ],
            [['🤍 Mẹo dùng bot', 'about_guide']],
        ],
    },
    ...CONTENT_PAGES,
};

export function toolkitPage(section: string): { text: string; reply_markup: Telegram.InlineKeyboardMarkup } | null {
    const page = Object.hasOwn(sections, section) ? sections[section] : puzzlePage(section);
    if (!page) {
        return null;
    }
    const keyboard: Telegram.InlineKeyboardButton[][] = (page.rows ?? []).map(row =>
        row.map(([text, id]) => ({ text, callback_data: `toolkit:${id}` })),
    );
    for (const [text, url] of page.links ?? []) {
        keyboard.push([{ text, url }]);
    }
    if (page.parent) {
        keyboard.push([{ text: '‹ Quay lại mục trước', callback_data: `toolkit:${page.parent}` }]);
    }
    if (section !== 'home') {
        keyboard.push([{ text: '‹ Menu chính', callback_data: 'toolkit:home' }]);
    }
    return { text: page.text, reply_markup: { inline_keyboard: keyboard } };
}
