import {
    createTelegramBotAPI,
    type BotUpdateServices,
    type GroupMemberProfile,
    type GroupReplyDeletion,
    type GroupSafetyActions,
} from '@chatgpt-telegram-workers/core';
import { createGroupSafetyTables, handleGroupSafetyStorage, type GroupSQL } from './group-safety-store';

interface ObjectNamespace {
    getByName(name: string): { fetch(request: string, init: RequestInit): Promise<Response> };
}

export interface WorkerBindings {
    TELEGRAM_TOKEN?: string;
    TIKTOK_APIFY_TOKEN?: string;
    TIKTOK_APIFY_JOBS?: ObjectNamespace;
    GROUP_REPLY_EXPIRY?: ObjectNamespace;
    GROUP_MEMBER_DIRECTORY?: ObjectNamespace;
}

export function botGroupServices(env: unknown): BotUpdateServices {
    const bindings = env as WorkerBindings | undefined;
    const expiry = bindings?.GROUP_REPLY_EXPIRY;
    const directory = bindings?.GROUP_MEMBER_DIRECTORY;
    const apifyJobs = bindings?.TIKTOK_APIFY_JOBS;
    async function call(namespace: ObjectNamespace, name: string, route: string, body: unknown): Promise<Response> {
        const response = await namespace.getByName(name).fetch(`https://group.internal/${route}`, {
            method: 'POST',
            body: JSON.stringify(body),
        });
        if (!response.ok) {
            throw new Error('Telegram group storage unavailable');
        }
        return response;
    }
    return {
        scheduleGroupReplyDeletion:
            expiry &&
            (async job => {
                await call(expiry, `${job.chatId}:${job.messageId}`, 'schedule', job);
            }),
        scheduleTikTokDownload:
            apifyJobs && bindings?.TIKTOK_APIFY_TOKEN?.trim()
                ? async job => {
                      await call(apifyJobs, `${job.chatId}:${job.messageId}`, 'schedule', job);
                  }
                : undefined,
        groupMemberDirectory: directory && {
            async remember(chatId, profiles, seenAt) {
                await call(directory, String(chatId), 'remember', { profiles, seenAt });
            },
            async find(chatId, name, byUsername) {
                const response = await call(directory, String(chatId), 'find', { name, byUsername });
                return (await response.json()) as number[];
            },
        },
        groupSafetyStore:
            directory &&
            (async (chatId, action, input) => {
                const response = await call(directory, String(chatId), 'moderation', { action, input });
                return (await response.json()) as GroupSafetyActions[typeof action]['result'];
            }),
    };
}

export interface AlarmState {
    storage: {
        get<T>(key: string): Promise<T | undefined>;
        put(key: string, value: unknown): Promise<void>;
        delete(key: string): Promise<boolean>;
        setAlarm(time: number): Promise<void>;
    };
}

export class GroupReplyExpiry {
    constructor(
        private readonly state: AlarmState,
        private readonly env: WorkerBindings,
    ) {}

    async fetch(request: Request): Promise<Response> {
        const job = (await request.json()) as GroupReplyDeletion;
        const storage = this.state.storage;
        const existing = await storage.get<GroupReplyDeletion>('deletion');
        const earliest = existing ?? job;
        if (!existing) {
            await storage.put('deletion', job);
        }
        await storage.setAlarm(earliest.deleteAt);
        return new Response(null, { status: 204 });
    }

    async alarm(): Promise<void> {
        const job = await this.state.storage.get<GroupReplyDeletion>('deletion');
        if (!job) {
            return;
        }
        const token = this.env.TELEGRAM_TOKEN?.trim();
        const response =
            token &&
            (await createTelegramBotAPI(token, job.apiDomain)
                .deleteMessage({ chat_id: job.chatId, message_id: job.messageId })
                .catch(() => null));
        if (!response || response.status === 429 || response.status >= 500) {
            throw new Error('Temporary Telegram group reply deletion failure');
        }
        if (!response.ok) {
            const error = (await response.json().catch(() => null)) as { description?: string } | null;
            if (error?.description !== 'Bad Request: message to delete not found') {
                console.warn('Unable to delete Telegram group reply', response.status);
            }
        }
        await this.state.storage.delete('deletion');
    }
}

interface DirectoryState {
    storage: {
        sql: GroupSQL;
    };
}

export class GroupMemberDirectory {
    constructor(private readonly state: DirectoryState) {
        this.state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS observed_members (
            id INTEGER PRIMARY KEY, first_name TEXT NOT NULL, full_name TEXT NOT NULL,
            username TEXT NOT NULL, seen_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS member_first_name ON observed_members(first_name);
        CREATE INDEX IF NOT EXISTS member_full_name ON observed_members(full_name);
        CREATE INDEX IF NOT EXISTS member_username ON observed_members(username);`);
        createGroupSafetyTables(this.state.storage.sql);
    }

    async fetch(request: Request): Promise<Response> {
        const sql = this.state.storage.sql;
        const path = new URL(request.url).pathname;
        if (path === '/moderation') {
            return handleGroupSafetyStorage(request, sql);
        }
        if (path === '/remember') {
            const { profiles, seenAt } = (await request.json()) as { profiles: GroupMemberProfile[]; seenAt: number };
            for (const member of profiles) {
                sql.exec(
                    `INSERT INTO observed_members (id, first_name, full_name, username, seen_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET first_name = excluded.first_name, full_name = excluded.full_name,
                        username = excluded.username, seen_at = excluded.seen_at
                    WHERE excluded.seen_at >= observed_members.seen_at AND (
                        excluded.first_name <> observed_members.first_name OR excluded.full_name <> observed_members.full_name OR
                        excluded.username <> observed_members.username OR excluded.seen_at - observed_members.seen_at >= 3600
                    )`,
                    member.id,
                    member.firstName,
                    member.fullName,
                    member.username,
                    seenAt,
                );
            }
            return new Response(null, { status: 204 });
        }
        const { name, byUsername } = (await request.json()) as { name: string; byUsername: boolean };
        const matches = byUsername
            ? sql.exec<{ id: number }>('SELECT id FROM observed_members WHERE username = ? LIMIT 9', name)
            : sql.exec<{ id: number }>(
                  'SELECT id FROM observed_members WHERE first_name = ? OR full_name = ? OR username = ? LIMIT 9',
                  name,
                  name,
                  name,
              );
        return Response.json(matches.toArray().map(row => row.id));
    }
}
