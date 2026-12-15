import type { I18n } from './index';

const vi: I18n = {
    env: { system_init_message: 'Bạn là một trợ lý hữu ích. Mặc định hãy trả lời bằng tiếng Việt tự nhiên, rõ ràng.' },
    command: {
        help: {
            summary: 'Các lệnh của bot:\n',
            help: 'Xem hướng dẫn sử dụng',
            new: 'Bắt đầu cuộc trò chuyện mới',
            start: 'Bắt đầu và xem ID Telegram của bạn',
            img: 'Tạo ảnh bằng /img kèm mô tả',
            version: 'Xem phiên bản hiện tại',
            system: 'Xem thông tin hệ thống',
            redo: 'Tạo lại câu trả lời gần nhất',
            echo: 'Lặp lại tin nhắn',
            models: 'Đổi mô hình AI',
            admin: 'Mở cài đặt quản trị',
        },
        new: { new_chat_start: 'Em mở cuộc trò chuyện mới rồi nè. Anh kể tiếp đi, ne~' },
    },
    callback_query: {
        open_model_list: 'Mở danh sách mô hình',
        select_provider: 'Chọn nhà cung cấp',
        select_model: 'Chọn mô hình',
        change_model: 'Đã đổi mô hình sang ',
        back: 'Quay lại',
    },
};

export default vi;
