import { ENV, GLOBAL_CONFIG_KEY, normalizeConfig } from '@chatgpt-telegram-workers/core';

export async function enablePublicAccessOnce(): Promise<void> {
    const database = ENV.DATABASE;
    const botId = ENV.TELEGRAM_TOKEN.split(':', 1)[0];
    if (!database || !botId) {
        return;
    }
    const marker = `deployment:public-access:${botId}`;
    if (await database.get(marker)) {
        return;
    }

    // Let failed reads surface so a temporary KV error cannot overwrite a saved configuration.
    const stored = await database.get(GLOBAL_CONFIG_KEY);
    const config = normalizeConfig(typeof stored === 'string' ? JSON.parse(stored) : stored);
    if (!config.settings.allowAllUsers) {
        config.settings.allowAllUsers = true;
        ENV.CONFIG = await ENV.getConfigStore().save(config);
    }
    await database.put(marker, '1');
}
