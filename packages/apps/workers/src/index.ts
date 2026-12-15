import { createApp, ENV } from '@chatgpt-telegram-workers/core';
import { botGroupServices } from './bot-group-services';
import { enablePublicAccessOnce } from './public-access';
import { retireTikTokCache } from './retire-tiktok-cache';

export { GroupMemberDirectory, GroupReplyExpiry } from './bot-group-services';
export { TikTokApifyJob } from './tiktok-apify-job';

/**
 * Cloudflare Workers 入口:最小依赖、自包含单文件。
 * 配置(含管理页)全部来自 @chatgpt-telegram-workers/core,本包无需任何第三方运行时依赖。
 */
const app = createApp({
    onRequest: env => {
        ENV.merge((env as Record<string, any>) ?? {});
    },
});

let menuSyncActive = false;
let nextMenuCheck = 0;

async function syncMenuOnStatusPage(env: unknown, host: string): Promise<void> {
    menuSyncActive = true;
    try {
        await retireTikTokCache(ENV.DATABASE);
        await enablePublicAccessOnce();
        await app.syncCommandMenus(env, host);
    } catch {
        console.warn('Could not synchronize Telegram command menus');
    } finally {
        menuSyncActive = false;
        nextMenuCheck = Date.now() + 60_000;
    }
}

export default {
    async fetch(request: Request, env: unknown, ctx: { waitUntil(promise: Promise<unknown>): void }) {
        const response = await app.fetch(request, env, task => ctx.waitUntil(task), botGroupServices(env));
        // Reconcile the configured bot's menu on the status page after a release.
        // The request cannot supply any registration settings.
        if (
            request.method === 'GET' &&
            new URL(request.url).pathname === '/' &&
            !menuSyncActive &&
            Date.now() >= nextMenuCheck
        ) {
            ctx.waitUntil(syncMenuOnStatusPage(env, new URL(request.url).host));
        }
        return response;
    },
};
