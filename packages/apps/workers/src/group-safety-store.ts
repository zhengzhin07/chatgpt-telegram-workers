import type { GroupSafetyActions, PendingLink } from '@chatgpt-telegram-workers/core';

export interface GroupSQL {
    exec<T = Record<string, unknown>>(query: string, ...params: (number | string)[]): { toArray(): T[] };
}

type GroupSafetyRequest = {
    [Action in keyof GroupSafetyActions]: { action: Action; input: GroupSafetyActions[Action]['input'] };
}[keyof GroupSafetyActions];

const REVIEW_WINDOW_MS = 2 * 24 * 60 * 60 * 1000;

export function createGroupSafetyTables(sql: GroupSQL): void {
    sql.exec(`CREATE TABLE IF NOT EXISTS group_link_reviews (
        id INTEGER PRIMARY KEY, expires_at INTEGER NOT NULL, state TEXT NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS group_link_reviews_state ON group_link_reviews(state, id);
    CREATE INDEX IF NOT EXISTS group_link_reviews_expiry ON group_link_reviews(expires_at);
    CREATE TABLE IF NOT EXISTS group_trusted_domains (domain TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS group_word_strikes (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS group_word_strikes_user ON group_word_strikes(user_id);`);
}

export async function handleGroupSafetyStorage(request: Request, sql: GroupSQL): Promise<Response> {
    const { action, input } = (await request.json()) as GroupSafetyRequest;
    const now = Date.now();
    switch (action) {
        case 'domains': {
            if (input.domain) {
                sql.exec(
                    input.allow
                        ? 'INSERT OR IGNORE INTO group_trusted_domains VALUES (?)'
                        : 'DELETE FROM group_trusted_domains WHERE domain = ?',
                    input.domain,
                );
            }
            return Response.json(
                sql
                    .exec<{ domain: string }>('SELECT domain FROM group_trusted_domains ORDER BY domain')
                    .toArray()
                    .map(row => row.domain),
            );
        }
        case 'stage': {
            sql.exec('DELETE FROM group_link_reviews WHERE expires_at <= ?', now);
            const saved = sql.exec(
                "INSERT OR IGNORE INTO group_link_reviews VALUES (?, ?, 'staged', ?) RETURNING id",
                input.post.id,
                now + REVIEW_WINDOW_MS,
                JSON.stringify(input.post),
            );
            return Response.json(saved.toArray().length === 1);
        }
        case 'ready':
            sql.exec("UPDATE group_link_reviews SET state = 'pending' WHERE id = ? AND state = 'staged'", input.id);
            return Response.json(true);
        case 'discard':
            sql.exec("DELETE FROM group_link_reviews WHERE id = ? AND state = 'staged'", input.id);
            return Response.json(true);
        case 'list':
            sql.exec('DELETE FROM group_link_reviews WHERE expires_at <= ?', now);
            return Response.json(
                sql
                    .exec<{ payload: string }>(
                        "SELECT payload FROM group_link_reviews WHERE state = 'pending' ORDER BY id DESC LIMIT 5",
                    )
                    .toArray()
                    .map(row => JSON.parse(row.payload) as PendingLink),
            );
        case 'view': {
            const [row] = sql
                .exec<{ payload: string }>(
                    "SELECT payload FROM group_link_reviews WHERE id = ? AND state = 'pending' AND expires_at > ?",
                    input.id,
                    now,
                )
                .toArray();
            return Response.json(row ? JSON.parse(row.payload) : null);
        }
        case 'claim': {
            const [row] = sql
                .exec<{ payload: string }>(
                    "UPDATE group_link_reviews SET state = 'sending' WHERE id = ? AND state = 'pending' AND expires_at > ? RETURNING payload",
                    input.id,
                    now,
                )
                .toArray();
            if (row && input.reject) {
                sql.exec("UPDATE group_link_reviews SET state = 'resolved', payload = '' WHERE id = ?", input.id);
            }
            return Response.json(row ? JSON.parse(row.payload) : null);
        }
        case 'finish':
            sql.exec(
                input.retry
                    ? "UPDATE group_link_reviews SET state = 'pending' WHERE id = ? AND state = 'sending'"
                    : "UPDATE group_link_reviews SET state = 'resolved', payload = '' WHERE id = ? AND state = 'sending'",
                input.id,
            );
            return Response.json(true);
        case 'strike': {
            const added =
                sql
                    .exec('INSERT OR IGNORE INTO group_word_strikes VALUES (?, ?) RETURNING id', input.id, input.userId)
                    .toArray().length === 1;
            const [row] = sql
                .exec<{ count: number }>(
                    'SELECT count(*) AS count FROM group_word_strikes WHERE user_id = ?',
                    input.userId,
                )
                .toArray();
            return Response.json({ count: row.count, added });
        }
    }
    return new Response(null, { status: 400 });
}
