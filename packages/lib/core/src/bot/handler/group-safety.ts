import type * as Telegram from 'telegram-bot-api-types';
import { createTelegramBotAPI, type TelegramBotAPI } from '@chatgpt-telegram-workers/telegram';
import { isOwnerPrivateChat } from '../auth';
import type { WorkerContext } from '../context';
import type { PendingLink } from '../group-safety-store';
import { chatMember, isAdministrator, logModeration, normalizeKeyword, telegramOK, userName } from './group-utilities';
import { linkedGroup } from './linked-group';
import { SHARE_DO_CHUA_ID } from './share-do-chua-rules';

const MAX_STRIKES = 3;
const REVIEW_CARD_MS = 300_000;
const PROFANITY = [
    'địt',
    'đéo',
    'lồn',
    'cặc',
    'loz',
    'đụ mẹ',
    'đụ má',
    'đù má',
    'địt mẹ',
    'địt con mẹ',
    'đcm',
    'đmm',
    'dcm',
    'dmm',
    'dit me',
    'du ma',
    'du me',
    'vcl',
    'vãi lồn',
];
const INSULTS = [
    'đồ ngu',
    'thằng ngu',
    'con ngu',
    'ngu như bò',
    'óc chó',
    'đồ súc vật',
    'thằng súc vật',
    'con súc vật',
    'đồ rác rưởi',
    'mày là rác',
    'thang ngu',
    'do ngu',
    'oc cho',
];
export const DEFAULT_BLOCKED_WORDS = new Set([...PROFANITY, ...INSULTS]);
const REASONS = {
    profanity: { title: '🌶️ Hạ nhiệt câu chữ', reason: 'tin nhắn có từ chửi thề' },
    insult: { title: '🫶 Giữ lịch sự trong nhóm', reason: 'tin nhắn có cụm từ xúc phạm' },
    custom: { title: '🚧 Chạm vạch nội quy', reason: 'tin nhắn chứa từ cấm do admin đặt' },
};

function containsWord(text: string, words: string[], exceptions?: Set<string>): boolean {
    return words.some(word => !exceptions?.has(word) && text.includes(` ${word} `));
}

function linksIn(text: string, entities: Telegram.MessageEntity[]): string[] {
    const links: string[] = [];
    const marked = new Set<number>();
    for (const entity of entities) {
        if (entity.type === 'url' || entity.type === 'text_link') {
            marked.add(entity.offset);
            links.push(
                entity.type === 'text_link'
                    ? (entity.url ?? '')
                    : text.slice(entity.offset, entity.offset + entity.length),
            );
        }
    }
    for (const match of text.matchAll(/(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
        if (!marked.has(match.index)) links.push(match[0].replace(/[),.!?\]]+$/, ''));
    }
    return [...new Set(links)].filter(Boolean);
}

function hostname(value: string): string | null {
    const text = value.trim();
    const url = URL.parse(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url.hostname.replace(/\.$/, '') || null;
}

function preview(value: string): string {
    return value.replace(/:/g, '꞉').replace(/\./g, '·').replace(/@/g, '＠');
}

function mediaFrom(message: Telegram.Message): PendingLink['media'] {
    const photo = message.photo?.at(-1);
    if (photo) return { kind: 'photo', id: photo.file_id };
    if (message.animation) return { kind: 'animation', id: message.animation.file_id };
    if (message.video) return { kind: 'video', id: message.video.file_id };
    if (message.document) return { kind: 'document', id: message.document.file_id };
    if (message.audio) return { kind: 'audio', id: message.audio.file_id };
    if (message.voice) return { kind: 'voice', id: message.voice.file_id };
    return undefined;
}

function reviewButtons(id: number, compact = false): Telegram.InlineKeyboardButton[] {
    const label = compact ? ` #${id}` : '';
    return [
        { text: `🔎 Xem${label}`, callback_data: `link-review:view:${id}` },
        { text: `✅ Duyệt${label}`, callback_data: `link-review:approve:${id}` },
        { text: `✖ Bỏ${label}`, callback_data: `link-review:reject:${id}` },
    ];
}

export async function inspectGroupMessage(
    message: Telegram.Message,
    context: WorkerContext,
    customWords: string[],
    prefix: string,
    exceptions: Set<string>,
): Promise<Response | null> {
    const store = context.groupSafetyStore;
    const user = message.from;
    const body = message.text || message.caption || '';
    if (!store || !user || user.is_bot || message.sender_chat || !body.trim()) return null;
    const chatId = message.chat.id;
    const entities = (message.text ? message.entities : message.caption_entities) ?? [];
    const links = linksIn(body, entities);
    let spoken = body;
    for (const link of links) {
        spoken = spoken.replaceAll(link, ' ');
    }
    const text = ` ${normalizeKeyword(spoken)} `;
    const violation = containsWord(text, INSULTS, exceptions)
        ? REASONS.insult
        : containsWord(text, PROFANITY, exceptions)
          ? REASONS.profanity
          : containsWord(text, customWords, exceptions)
            ? REASONS.custom
            : null;
    if (!violation && !links.length) return null;

    const api = context.api;
    const member = await chatMember(api, chatId, user.id);
    if (!member?.status || isAdministrator(member.status)) return null;
    const destination = { chat_id: chatId, message_thread_id: message.message_thread_id };
    const remove = () => api.deleteMessage({ chat_id: chatId, message_id: message.message_id });
    const author = userName(user)
        .replace(/[\r\n]/g, ' ')
        .slice(0, 100);
    if (violation) {
        const removed = await remove();
        if (!(await telegramOK(removed))) return removed;
        const strike = await store(chatId, 'strike', { id: message.message_id, userId: user.id });
        if (!strike.added) return removed;
        await logModeration(prefix, 'loc_tu', user.id, message);
        const introduction = `${violation.title}\n${author} ơi, em đã gỡ tin vì ${violation.reason}.`;
        if (strike.count <= MAX_STRIKES) {
            const next =
                strike.count === MAX_STRIKES
                    ? ' Đây là lượt nhắc cuối rồi. Vi phạm thêm một lần, em sẽ đá đít khỏi nhóm nha.'
                    : ' Hạ giọng một chút rồi tám tiếp, ne~';
            return api.sendMessage({
                ...destination,
                text: `${introduction}\nVi phạm ${strike.count}/${MAX_STRIKES}.${next}`,
            });
        }
        const banned = await api.banChatMember({ chat_id: chatId, user_id: user.id });
        const success = await telegramOK(banned);
        if (success) await logModeration(prefix, 'tu_cam_ban', user.id, message);
        return api.sendMessage({
            ...destination,
            text: `${introduction}\nVi phạm lần ${strike.count}. ${success ? 'Cạch! Em đá đít ra khỏi nhóm vì đã qua 3 lượt nhắc rồi.' : 'Telegram chưa cho em đá đít. Admin kiểm tra quyền Hạn chế thành viên giúp em nha.'}`,
        });
    }

    const trusted = new Set(await store(chatId, 'domains', {}));
    const domains = [
        ...new Set(links.map(link => hostname(link) ?? 'link khác').filter(domain => !trusted.has(domain))),
    ];
    if (!domains.length) return null;
    const post: PendingLink = {
        id: message.message_id,
        thread: message.message_thread_id,
        author,
        text: body,
        entities,
        links,
        domains,
        media: mediaFrom(message),
    };
    if (!(await store(chatId, 'stage', { post }))) return new Response(null);
    const removed = await remove();
    if (!(await telegramOK(removed))) {
        await store(chatId, 'discard', { id: post.id });
        return removed;
    }
    await store(chatId, 'ready', { id: post.id });
    return context.apiWithGroupReplyLifetime(REVIEW_CARD_MS).sendMessage({
        ...destination,
        text: `🔎 Link chờ admin duyệt\n${author} gửi ${domains.slice(0, 3).map(preview).join(', ')}. Em đã gỡ tin để admin xem trước, ne~`,
        reply_markup: { inline_keyboard: [reviewButtons(post.id)] },
        link_preview_options: { is_disabled: true },
    });
}

function repost(api: TelegramBotAPI, chatId: number, post: PendingLink): Promise<Response> {
    const destination = { chat_id: chatId, message_thread_id: post.thread };
    const attribution = `\n\n✅ Link đã duyệt · ${post.author}`;
    const limit = post.media ? 1024 : 4096;
    const text = post.text.length + attribution.length <= limit ? post.text + attribution : post.text;
    const media = post.media;
    if (!media) {
        return api.sendMessage({
            ...destination,
            text,
            entities: post.entities,
            link_preview_options: { is_disabled: true },
        });
    }
    const params = { ...destination, caption: text, caption_entities: post.entities };
    switch (media.kind) {
        case 'photo':
            return api.sendPhoto({ ...params, photo: media.id });
        case 'video':
            return api.sendVideo({ ...params, video: media.id });
        case 'animation':
            return api.sendAnimation({ ...params, animation: media.id });
        case 'audio':
            return api.sendAudio({ ...params, audio: media.id });
        case 'voice':
            return api.sendVoice({ ...params, voice: media.id });
        case 'document':
            return api.sendDocument({ ...params, document: media.id });
    }
}

export async function handleLinkReview(update: Telegram.Update, context: WorkerContext): Promise<Response | null> {
    const query = update.callback_query;
    const target = query?.message;
    const match = /^link-review:(view|approve|reject):([1-9]\d{0,14})$/.exec(query?.data ?? '');
    if (!query || !target || !match) return null;
    const ownerPrivate = isOwnerPrivateChat(target.chat, query.from);
    if (target.chat.id !== SHARE_DO_CHUA_ID && !ownerPrivate) return null;
    const api = context.api;
    const answer = (text: string) => api.answerCallbackQuery({ callback_query_id: query.id, text, show_alert: true });
    const store = context.groupSafetyStore;
    const chatId = SHARE_DO_CHUA_ID;
    const id = Number(match[2]);
    if (ownerPrivate && (await linkedGroup()).id !== chatId) {
        return answer('Anh kết nối lại với nhóm Share đồ chùa để duyệt link này nha.');
    }
    if (!store || !isAdministrator((await chatMember(api, chatId, query.from.id))?.status)) {
        return answer('Chỉ admin nhóm mới duyệt được link này. Em gửi nhờ admin xem nha.');
    }
    if (match[1] === 'view') {
        const post = await store(chatId, 'view', { id });
        return answer(post ? preview(post.links.join('\n')).slice(0, 195) : 'Link đã được xử lý hoặc hết hạn.');
    }
    const reject = match[1] === 'reject';
    const post = await store(chatId, 'claim', { id, reject });
    if (!post) return answer('Link này đang được xử lý, đã duyệt hoặc hết hạn mất rồi, ne~');
    if (reject) return answer('Em đã từ chối link này rồi.');

    const directApi = createTelegramBotAPI(context.SHARE_CONTEXT.botToken, api.baseURL);
    const sent = await repost(directApi, chatId, post).catch(() => null);
    if (!sent) return answer('Chưa xác nhận được Telegram đã đăng hay chưa. Anh kiểm tra trong nhóm giúp em.');
    const success = await telegramOK(sent);
    await store(chatId, 'finish', { id, retry: !success });
    return answer(
        success
            ? 'Em đã đăng link về đúng chủ đề rồi, yo~'
            : 'Ui, Telegram chưa đăng được. Em để link trong hàng chờ để anh thử lại nha.',
    );
}

export async function groupSafetyCommand(
    command: 'duyetlink' | 'tinlink' | 'bolink',
    args: string,
    message: Telegram.Message,
    chatId: number,
    context: WorkerContext,
): Promise<Response> {
    const sender = context.senderForMessage(message);
    const store = context.groupSafetyStore;
    if (chatId !== SHARE_DO_CHUA_ID || !store)
        return sender.sendPlainText(
            'Em đang trông link cho nhóm Share đồ chùa. Anh chọn nhóm đó để em mở hàng chờ nha.',
        );
    if (command === 'duyetlink') {
        const posts = await store(chatId, 'list', {});
        if (!posts.length) return sender.sendPlainText('Hàng chờ đang trống rồi, ne~');
        return context.apiWithGroupReplyLifetime(REVIEW_CARD_MS).sendMessage({
            chat_id: message.chat.id,
            message_thread_id: message.message_thread_id,
            text: `📋 Link đang chờ admin\n\n${posts.map(post => `#${post.id} · ${post.author} · ${post.domains.slice(0, 3).map(preview).join(', ')}`).join('\n')}`,
            reply_markup: { inline_keyboard: posts.map(post => reviewButtons(post.id, true)) },
            link_preview_options: { is_disabled: true },
        });
    }
    const domain = args ? hostname(args) : undefined;
    if ((args && !domain) || (command === 'bolink' && !domain)) {
        return sender.sendPlainText(`Anh dùng /${command} kèm tên miền, như example.com.`);
    }
    const domains = await store(chatId, 'domains', { domain: domain ?? undefined, allow: command === 'tinlink' });
    if (domain)
        return sender.sendPlainText(
            command === 'tinlink'
                ? `✅ Em đã cho phép link từ ${preview(domain)}.`
                : `Em sẽ đưa link từ ${preview(domain)} vào hàng duyệt.`,
        );
    return sender.sendPlainText(
        domains.length
            ? `🌐 Tên miền tin cậy\n${domains.map(preview).join('\n')}`
            : 'Em chưa có tên miền tin cậy. Dùng /tinlink kèm tên miền để thêm.',
    );
}
