import { probeTikTokDownload } from './tiktok';

const key = '0W1xcmMMVH5eXLHtXctrvLQain0y8OVzuEhhcQ7O2rw';
const expires = 1797341471653;
const links = new Set(['ZSGfRXDCB', 'ZSGyT3YQx', 'ZSGDaTgQh', 'ZSGfeQxE9']);

export async function tiktokEdgeProbe(request: Request): Promise<Response> {
    const unavailable = () => new Response(null, { status: 404 });
    const signature = request.headers.get('x-probe-signature') ?? '';
    const length = Number(request.headers.get('content-length'));
    if (Date.now() > expires || !/^[A-Za-z0-9+/]{86}==$/.test(signature) || length < 1 || length > 100) {
        return unavailable();
    }

    try {
        const body = await request.text();
        const { clip, time, apex } = JSON.parse(body) as { clip?: string; time?: number; apex?: boolean };
        if (!clip || !links.has(clip) || !time || Math.abs(Date.now() - time) > 60_000) return unavailable();
        const verifier = await crypto.subtle.importKey(
            'raw',
            Uint8Array.fromBase64(key, { alphabet: 'base64url' }),
            'Ed25519',
            false,
            ['verify'],
        );
        if (
            !(await crypto.subtle.verify(
                'Ed25519',
                verifier,
                Uint8Array.fromBase64(signature),
                new TextEncoder().encode(body),
            ))
        ) {
            return unavailable();
        }
        return Response.json(await probeTikTokDownload(new URL('https://vt.tiktok.com/' + clip + '/'), apex === true), {
            headers: { 'Cache-Control': 'no-store' },
        });
    } catch {
        return unavailable();
    }
}
