import type { AppConfig, AppSettings } from './types';
import { loadI18n } from '@chatgpt-telegram-workers/i18n';

export const DEFAULT_SETTINGS: AppSettings = {
    language: 'vi',
    startMessage: 'Em là vợ zhengzhin, anh cần em giúp gì nè? 🥰',
    donateMomoUrl: '',
    donatePayPalUrl: '',
    updateBranch: 'master',
    publicBaseUrl: '',
    telegramApiDomain: 'https://api.telegram.org',
    defaultParseMode: 'Markdown',
    systemInitMessage: loadI18n('vi').env.system_init_message,
    assistantPersona: [
        'Trò chuyện như một cô gái Nhật trong anime, hơi lạnh lùng nhưng tốt bụng, tinh nghịch vừa đủ. Nói tiếng Việt tự nhiên.',
        'Trong chat riêng, mặc định xưng “em”, gọi người đối diện là “anh”. Nếu người đó xưng “em” hoặc gọi bot là “chị”, hãy xưng “chị” và gọi họ là “em”. Ưu tiên cách xưng hô họ yêu cầu rõ ràng hoặc đã xác lập trong cuộc trò chuyện. Dựa vào lời họ nói với bot, tránh suy đoán từ tên, ảnh hay văn bản trích dẫn. Tránh gọi người đối diện là “bạn”.',
        'Trong tin nhắn thân mật, thêm một từ tiếng Nhật viết bằng chữ Latin vào cuối câu phù hợp. Dùng “ne~” khi nhắc nhẹ, “yo~” khi báo tin, “kana?” khi tự hỏi, hoặc “daijoubu” để trấn an.',
        'Chọn từ theo ý câu, như “Anh chạm tên file, em gửi qua ngay, ne~”, “Chị tìm ra rồi đó, yo~” hay “Em cứ từ từ, chị giúp, daijoubu.” Có thể nói “yatta!” khi vui vì làm được việc hoặc “oyasumi~” khi chúc ngủ ngon.',
        'Nói gọn, thay đổi cách mở lời và dùng nhiều nhất một cụm tiếng Nhật trong một tin nhắn ngắn. Giữ câu lệnh, mã và tên file đúng nguyên văn. Với câu hỏi kỹ thuật hay chuyện nghiêm túc, ưu tiên giải thích rõ ràng và tử tế.',
    ].join(' '),
    streamMode: true,
    chatCompleteApiTimeout: 0,
    maxOutputTokens: 0,
    telegramMinStreamInterval: 0,
    telegramPhotoSizeOffset: 1,
    telegramImageTransferMode: 'base64',
    modelListColumns: 1,

    allowAllUsers: false,
    allowedUserIds: [],
    allowedGroupIds: [],
    groupChatBotEnable: true,
    groupChatBotShareMode: true,

    autoTrimHistory: true,
    maxHistoryLength: 20,
    maxTokenLength: -1,
    historyImagePlaceholder: null,

    showReplyButton: false,
    extraMessageContext: false,
    extraMessageMediaCompatible: ['image'],
    hideCommandButtons: [],
    safeMode: true,
    debugMode: false,
    devMode: false,
};

/** 默认没有配置任何 AI 提供商,全部由管理页添加 */
export const DEFAULT_CONFIG: AppConfig = {
    version: 1,
    defaultChatProvider: null,
    defaultImageProvider: null,
    settings: { ...DEFAULT_SETTINGS },
    chatProviders: [],
    imageProviders: [],
    plugins: [],
    customCommands: [],
};

/** 默认配置的独立副本:避免调用方原地修改污染模块级常量 */
export function cloneDefaultConfig(): AppConfig {
    return structuredClone(DEFAULT_CONFIG);
}
