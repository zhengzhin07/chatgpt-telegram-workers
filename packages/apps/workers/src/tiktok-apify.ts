const API = 'https://api.apify.com';
const ACTOR = 'clockworks~tiktok-scraper';
const MAX_RUN_CHARGE_USD = 0.5;
const MAX_VIDEO_BYTES = 45 * 1024 * 1024;
const STORE_ID = /^[A-Za-z0-9]{10,32}$/;

export interface ApifyTikTokRun {
    id: string;
    status: string;
    defaultKeyValueStoreId: string;
    defaultDatasetId: string;
    defaultRequestQueueId?: string;
}

export class ApifyTikTok {
    constructor(private readonly token: string) {}

    private request(path: string, init: RequestInit = {}): Promise<Response> {
        return fetch(`${API}/v2/${path}`, {
            ...init,
            headers: { Authorization: `Bearer ${this.token}`, ...init.headers },
            redirect: 'manual',
            signal: AbortSignal.timeout(12_000),
        });
    }

    private async json<T>(path: string, init?: RequestInit): Promise<T> {
        const response = await this.request(path, init);
        if (!response.ok) {
            await response.body?.cancel();
            throw new Error(`Apify request failed (${response.status})`);
        }
        return (await response.json()) as T;
    }

    async start(source: string, videoId: string): Promise<ApifyTikTokRun> {
        const url = new URL(source);
        const id = /^\/@[\w.]{1,50}\/video\/(\d{15,25})$/.exec(url.pathname)?.[1];
        if (
            url.origin !== 'https://www.tiktok.com' ||
            url.username ||
            url.password ||
            url.search ||
            url.hash ||
            id !== videoId
        ) {
            throw new Error('Apify requires a verified public TikTok video URL');
        }
        const { data: user } = await this.json<{
            data?: { plan?: { monthlyBasePriceUsd?: number; monthlyUsageCreditsUsd?: number } };
        }>('users/me');
        if (user?.plan?.monthlyBasePriceUsd !== 0 || (user.plan.monthlyUsageCreditsUsd ?? 0) < MAX_RUN_CHARGE_USD) {
            throw new Error('Apify Free plan with usage credits is required');
        }
        const options = new URLSearchParams({
            timeout: '90',
            maxTotalChargeUsd: String(MAX_RUN_CHARGE_USD),
            restartOnError: 'false',
        });
        const { data: run } = await this.json<{ data: ApifyTikTokRun }>(`acts/${ACTOR}/runs?${options}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ postURLs: [url.href], resultsPerPage: 1, shouldDownloadVideos: true }),
        });
        if (
            !STORE_ID.test(run?.id) ||
            !STORE_ID.test(run?.defaultDatasetId) ||
            !STORE_ID.test(run?.defaultKeyValueStoreId)
        ) {
            throw new Error('Apify did not return the temporary storage IDs');
        }
        return run;
    }

    async status(run: ApifyTikTokRun): Promise<string> {
        const { data } = await this.json<{ data: ApifyTikTokRun }>(`actor-runs/${run.id}`);
        return data.status;
    }

    async abort(run: ApifyTikTokRun): Promise<void> {
        const response = await this.request(`actor-runs/${run.id}/abort`, { method: 'POST' });
        await response.body?.cancel();
        if (!response.ok && response.status !== 404) throw new Error('Apify could not abort the run');
    }

    async video(run: ApifyTikTokRun, id: string): Promise<File> {
        const items = await this.json<
            Array<{ id?: string; mediaUrls?: unknown; videoMeta?: { downloadAddr?: unknown } }>
        >(`datasets/${run.defaultDatasetId}/items?limit=1&clean=true`);
        const item = items[0];
        if (item?.id !== id) throw new Error('Apify returned no matching video');
        const mediaUrls = Array.isArray(item.mediaUrls) ? item.mediaUrls.slice(0, 5) : [];
        const prefix = `/v2/key-value-stores/${run.defaultKeyValueStoreId}/records/`;
        const record = [...mediaUrls, item.videoMeta?.downloadAddr]
            .map(value => (typeof value === 'string' ? URL.parse(value) : null))
            .find(url => url?.origin === API && !url.username && !url.password && url.pathname.startsWith(prefix));
        const key = record && decodeURIComponent(record.pathname.slice(prefix.length));
        if (!key || /[\/\\\u0000-\u001f]/u.test(key) || key.length > 256)
            throw new Error('Apify returned no run-owned MP4');
        const response = await this.request(
            `key-value-stores/${run.defaultKeyValueStoreId}/records/${encodeURIComponent(key)}`,
        );
        if (!response.ok || !response.body || Number(response.headers.get('Content-Length')) > MAX_VIDEO_BYTES) {
            await response.body?.cancel();
            throw new Error('Apify MP4 is unavailable or too large');
        }
        let length = 0;
        const capped = response.body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, stream) {
                    length += chunk.byteLength;
                    if (length > MAX_VIDEO_BYTES) throw new Error('Apify MP4 is too large');
                    stream.enqueue(chunk);
                },
            }),
        );
        const bytes = await new Response(capped).arrayBuffer();
        if (new TextDecoder().decode(bytes.slice(4, 8)) !== 'ftyp') throw new Error('Apify did not return an MP4');
        return new File([bytes], `tiktok-${id}.mp4`, { type: 'video/mp4' });
    }

    async clean(run: ApifyTikTokRun): Promise<void> {
        const stores = [`key-value-stores/${run.defaultKeyValueStoreId}`, `datasets/${run.defaultDatasetId}`];
        if (run.defaultRequestQueueId && STORE_ID.test(run.defaultRequestQueueId)) {
            stores.push(`request-queues/${run.defaultRequestQueueId}`);
        }
        const results = await Promise.allSettled(
            stores.map(async path => {
                const response = await this.request(path, { method: 'DELETE' });
                await response.body?.cancel();
                if (!response.ok && response.status !== 404)
                    throw new Error('Apify could not clean the temporary store');
            }),
        );
        if (results.some(result => result.status === 'rejected')) throw new Error('Apify cleanup needs to be retried');
    }
}
