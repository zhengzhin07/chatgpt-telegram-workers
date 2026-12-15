import type * as Telegram from 'telegram-bot-api-types';

export interface PendingLink {
    id: number;
    thread?: number;
    author: string;
    text: string;
    entities?: Telegram.MessageEntity[];
    links: string[];
    domains: string[];
    media?: { kind: 'photo' | 'video' | 'animation' | 'document' | 'audio' | 'voice'; id: string };
}

export interface GroupSafetyActions {
    domains: { input: { domain?: string; allow?: boolean }; result: string[] };
    stage: { input: { post: PendingLink }; result: boolean };
    ready: { input: { id: number }; result: boolean };
    discard: { input: { id: number }; result: boolean };
    list: { input: Record<string, never>; result: PendingLink[] };
    view: { input: { id: number }; result: PendingLink | null };
    claim: { input: { id: number; reject?: boolean }; result: PendingLink | null };
    finish: { input: { id: number; retry?: boolean }; result: boolean };
    strike: { input: { id: number; userId: number }; result: { count: number; added: boolean } };
}

export type GroupSafetyStore = <Action extends keyof GroupSafetyActions>(
    chatId: number,
    action: Action,
    input: GroupSafetyActions[Action]['input'],
) => Promise<GroupSafetyActions[Action]['result']>;
