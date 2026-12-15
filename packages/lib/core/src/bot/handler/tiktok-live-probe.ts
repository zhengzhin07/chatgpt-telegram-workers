import { traceTikTokSource } from './tiktok';

const publicKey = '0uwBk2/sOfgDeYnL0ZJshYZC9VyXmIsO63Qhy9XIRKQ=';

export async function tiktokLiveProbe(request: Request): Promise<Response> {
    const unavailable = () => new Response(null, { status: 404 });
    const signature = request.headers.get('x-probe-signature') ?? '';
    const length = Number(request.headers.get('content-length'));
    if (!/^[A-Za-z0-9+/]{86}==$/.test(signature) || length < 1 || length > 4096) return unavailable();
    try {
        const body = await request.text();
        const { time, url, media } = JSON.parse(body) as { time?: number; url?: string; media?: unknown };
        if (!time || Math.abs(Date.now() - time) > 90_000 || typeof url !== 'string') return unavailable();
        const key = await crypto.subtle.importKey('raw', Uint8Array.fromBase64(publicKey), 'Ed25519', false, [
            'verify',
        ]);
        if (
            !(await crypto.subtle.verify(
                'Ed25519',
                key,
                Uint8Array.fromBase64(signature),
                new TextEncoder().encode(body),
            ))
        ) {
            return unavailable();
        }
        return Response.json(await traceTikTokSource(url, typeof media === 'string' ? media : undefined), {
            headers: { 'Cache-Control': 'no-store' },
        });
    } catch {
        return unavailable();
    }
}
