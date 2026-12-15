import type * as Telegram from 'telegram-bot-api-types';
import { ENV } from '@chatgpt-telegram-workers/config';
import type { WorkerContext } from '../context';
import { chatMember, isAdministrator } from './group-utilities';
import { SHARE_DO_CHUA_ID } from './share-do-chua-rules';

export interface ManagedGroup {
    id: number;
    type: 'group' | 'supergroup';
    title: string;
    username?: string;
}

export const GROUP_CONNECTION_COMMAND = 'ketnoinhom';
const DEFAULT_GROUP: ManagedGroup = { id: SHARE_DO_CHUA_ID, type: 'supergroup', title: 'Share đồ chùa' };

function connectionKey(): string {
    return `group:linked:${ENV.ADMIN_ID}`;
}

export function managedGroup(chat: Telegram.Chat): ManagedGroup | null {
    if (chat.type !== 'group' && chat.type !== 'supergroup') return null;
    return {
        id: chat.id,
        type: chat.type,
        title: chat.title || `Nhóm ${chat.id}`,
        username: 'username' in chat ? chat.username : undefined,
    };
}

export async function linkedGroup(): Promise<ManagedGroup> {
    const raw = await ENV.DATABASE.get(connectionKey());
    return raw ? (JSON.parse(raw) as ManagedGroup) : DEFAULT_GROUP;
}

export async function connectGroup(
    input: string,
    message: Telegram.Message,
    context: WorkerContext,
): Promise<Response> {
    const sender = context.senderForMessage(message);
    if (!input) {
        const group = await linkedGroup();
        const actor = message.from?.id;
        if (!actor || !isAdministrator((await chatMember(context.api, group.id, actor))?.status)) {
            return sender.sendPlainText(
                'Em chưa xác nhận được quyền admin của anh trong nhóm đang chọn. Dùng /ketnoinhom <ID nhóm> để kết nối lại.',
            );
        }
        return sender.sendPlainText(
            `🔗 Đang quản trị ${group.title} · ${group.id}\nGõ /quanlynhom để xem lệnh. Đổi nhóm bằng /ketnoinhom <ID nhóm>.`,
        );
    }
    if (!/^-[1-9]\d{0,15}$/.test(input) || !Number.isSafeInteger(Number(input)) || !message.from) {
        return sender.sendPlainText('Dùng /ketnoinhom <ID nhóm>. Gõ /getid trong nhóm để lấy ID bắt đầu bằng dấu trừ.');
    }
    const id = Number(input);
    const api = context.api;
    const [response, actor, bot] = await Promise.all([
        api.getChat({ chat_id: id }),
        chatMember(api, id, message.from.id),
        chatMember(api, id, context.SHARE_CONTEXT.botId),
    ]);
    const data = response.ok
        ? ((await response.json().catch(() => null)) as { ok?: boolean; result?: Telegram.Chat } | null)
        : null;
    const group = data?.ok && data.result ? managedGroup(data.result) : null;
    if (!group || group.id !== id || !isAdministrator(actor?.status) || !isAdministrator(bot?.status)) {
        return sender.sendPlainText(
            'Em chưa kết nối được. Anh kiểm tra ID và quyền quản trị của anh lẫn bot trong nhóm nha.',
        );
    }
    await ENV.DATABASE.put(connectionKey(), JSON.stringify(group));
    return sender.sendPlainText(
        `🔗 Em đã kết nối với ${group.title} · ${group.id}. Gõ /quanlynhom để xem lệnh quản trị từ đây nha.`,
    );
}

export function groupMessageId(input: string, group: ManagedGroup): number | null {
    if (/^[1-9]\d{0,14}$/.test(input)) return Number(input);
    const url = URL.parse(input);
    if (!url || url.origin !== 'https://t.me' || url.username || url.password) return null;
    const privateLink = /^\/c\/(\d+)\/(?:\d+\/)?([1-9]\d{0,14})\/?$/.exec(url.pathname);
    if (privateLink) return `-100${privateLink[1]}` === String(group.id) ? Number(privateLink[2]) : null;
    const publicLink = /^\/([a-z0-9_]+)\/(?:\d+\/)?([1-9]\d{0,14})\/?$/i.exec(url.pathname);
    return publicLink && publicLink[1].toLowerCase() === group.username?.toLowerCase() ? Number(publicLink[2]) : null;
}
