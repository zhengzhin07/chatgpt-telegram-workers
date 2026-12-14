import type * as Telegram from 'telegram-bot-api-types';

export interface GroupMemberProfile {
    id: number;
    firstName: string;
    fullName: string;
    username: string;
}

export interface GroupMemberDirectory {
    remember(chatId: number, profiles: GroupMemberProfile[], seenAt: number): Promise<void>;
    find(chatId: number, name: string, byUsername: boolean): Promise<number[]>;
}

export function normalizeMemberName(name: string): string {
    return name
        .normalize('NFD')
        .replace(/\p{Mark}/gu, '')
        .toLowerCase()
        .replace(/đ/g, 'd')
        .trim()
        .replace(/\s+/g, ' ');
}

export function groupMemberProfile(user: Telegram.User): GroupMemberProfile {
    const { id, first_name, last_name, username } = user;
    return {
        id,
        firstName: normalizeMemberName(first_name),
        fullName: normalizeMemberName([first_name, last_name].filter(Boolean).join(' ')),
        username: username?.toLowerCase() ?? '',
    };
}
