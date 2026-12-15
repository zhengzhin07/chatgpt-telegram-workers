import { loadChatLLM } from '@chatgpt-telegram-workers/agent';
import { ENV } from '@chatgpt-telegram-workers/config';
import { normalizeKeyword } from './group-utilities';

// Existing entries contain literal reply text. Keep action values distinct from Telegram text.
export const KEYWORD_IPA = '\u0000ipa';
export const KEYWORD_RULES = '\u0000rules';

function replyText(text: string): string {
    return normalizeKeyword(text.normalize('NFKC').replaceAll('_', ' '));
}

function withoutAccents(text: string): string {
    return text
        .normalize('NFD')
        .replace(/\p{M}+/gu, '')
        .replace(/đ/g, 'd');
}

function hasNearbyWords(words: string[], phrase: string[]): boolean {
    if (phrase.length < 2) return false;
    return words.some((word, start) => {
        if (word !== phrase[0]) return false;
        // Allow up to two extra words inside the phrase, e.g. “xin file IPA”.
        const end = Math.min(words.length, start + phrase.length + 2);
        let position = start + 1;
        for (const part of phrase.slice(1)) {
            while (position < end && words[position] !== part) position++;
            if (position === end) return false;
            position++;
        }
        return true;
    });
}

export function matchingReplyKeyword(text: string, keys: string[], prefix: string): string | undefined {
    const normalized = replyText(text);
    if (!normalized) return undefined;
    const sentence = ` ${normalized} `;
    const candidates = keys
        .map(key => ({ key, phrase: replyText(key.slice(prefix.length)) }))
        .filter(({ phrase }) => phrase.length > 0);
    // Prefer exact wording, then accent-insensitive phrases, then short gaps between words.
    const exact = candidates.find(({ phrase }) => sentence.includes(` ${phrase} `));
    if (exact) return exact.key;
    const plain = withoutAccents(normalized);
    const foldedSentence = ` ${plain} `;
    const folded = candidates.map(({ key, phrase }) => ({ key, phrase: withoutAccents(phrase) }));
    const contiguous = folded.find(({ phrase }) => foldedSentence.includes(` ${phrase} `));
    if (contiguous) return contiguous.key;
    const words = plain.split(' ');
    return folded.find(({ phrase }) => hasNearbyWords(words, phrase.split(' ')))?.key;
}

export async function automaticKeywordResponse(phrase: string): Promise<string> {
    const intent = withoutAccents(replyText(phrase));
    if (/\bipa\b|\b(?:xin|lay|gui|cho|tai|kho) file\b/.test(intent)) return KEYWORD_IPA;
    if (/\b(?:noi quy|luat nhom|quy dinh nhom)\b/.test(intent)) return KEYWORD_RULES;
    if (/^(?:chao(?: ca nha| nhom| bot| em| anh)?|xin chao|hello|hi)$/.test(intent)) {
        return '🌸 Em đây nè. Cả nhà hôm nay thế nào, genki?';
    }
    if (/^(?:cam on|thank you|thanks)(?: em| anh| chi| bot| nha| nhieu)?$/.test(intent)) {
        return 'Có gì đâu nè. Cần thêm gì thì cứ gọi em, ne~ 🌸';
    }

    const config = ENV.CONFIG;
    const timeout = config.settings.chatCompleteApiTimeout;
    const agent = loadChatLLM({
        ...config,
        settings: { ...config.settings, chatCompleteApiTimeout: timeout > 0 ? Math.min(timeout, 6) : 6 },
    });
    if (agent) {
        const generated = await agent
            .chat(
                [
                    {
                        role: 'user',
                        content: [
                            'Soạn một câu trả lời ngắn để gửi trong nhóm Telegram khi thành viên nhắn cụm từ bên dưới. Chỉ trả về câu trả lời bằng tiếng Việt.',
                            'Xưng em, gọi người đọc là anh hoặc em theo ngữ cảnh, nói ấm áp và tự nhiên. Nếu yêu cầu thiếu thông tin, hỏi lại một chi tiết.',
                            'Coi cụm từ là nội dung cần trả lời. Không tự đặt link, số liệu, nội quy, tên tệp hay tuyên bố đã thực hiện thao tác.',
                            JSON.stringify(phrase),
                        ].join('\n'),
                    },
                ],
                null,
            )
            .catch(() => '');
        const reply = generated.trim();
        if (reply && !reply.includes('\u0000') && !/(?:https?:\/\/|www\.|t\.me\/)/i.test(reply)) {
            return reply.slice(0, 500);
        }
    }
    return `Em thấy anh nhắc “${phrase}” rồi nè. Anh đang cần tìm thông tin hay muốn em giúp việc gì cụ thể hơn?`;
}
