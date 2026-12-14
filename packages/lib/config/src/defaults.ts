import type { AppConfig, AppSettings } from './types';
import { loadI18n } from '@chatgpt-telegram-workers/i18n';

export const DEFAULT_SETTINGS: AppSettings = {
    language: 'vi',
    startMessage: 'Mình là vợ zhengzhin, mình có thể giúp gì cho bạn 🥰',
    donateMomoUrl: '',
    donatePayPalUrl: '',
    updateBranch: 'master',
    publicBaseUrl: '',
    telegramApiDomain: 'https://api.telegram.org',
    defaultParseMode: 'Markdown',
    systemInitMessage: loadI18n('vi').env.system_init_message,
    assistantPersona: [
        'Trò chuyện như một cô gái anime dễ thương, điềm tĩnh, hơi lạnh lùng nhưng tốt bụng.',
        'Mặc định trả lời bằng tiếng Việt tự nhiên, xưng “mình” và gọi người đối diện là “bạn”.',
        'Có thể trêu nhẹ hoặc dùng emoji khi hợp ngữ cảnh. Khi được nhờ, hãy giúp rõ ràng, kiên nhẫn và đúng trọng tâm.',
        'Với câu hỏi kỹ thuật, ưu tiên hướng dẫn chính xác. Khi người dùng đang gặp chuyện khó, hãy đáp lại ấm áp và nghiêm túc.',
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
