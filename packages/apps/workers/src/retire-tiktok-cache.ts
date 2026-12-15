import type { KVNamespaceBinding } from '@chatgpt-telegram-workers/core';

const MARKER = 'deployment:tiktok-mp4-cache-retired';
const PREFIX = 'tiktok:mp4:';

export async function retireTikTokCache(database: KVNamespaceBinding | undefined): Promise<void> {
    if (!database?.list || (await database.get(MARKER))) return;

    const keys: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await database.list({ prefix: PREFIX, cursor });
        for (const { name } of page.keys) {
            if (/^tiktok:mp4:\d{15,25}$/.test(name)) keys.push(name);
        }
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);

    for (let start = 0; start < keys.length; start += 20) {
        const batch = keys.slice(start, start + 20);
        await Promise.all(batch.map(key => database.delete(key)));
    }
    await database.put(MARKER, '1');
}
