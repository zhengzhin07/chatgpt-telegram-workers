import type * as Telegram from 'telegram-bot-api-types';
import type { MessageSender } from '@chatgpt-telegram-workers/telegram';

const APPLE_RELEASES = 'https://developer.apple.com/news/releases/';
const APPLE_RELEASE_FEED = `${APPLE_RELEASES}rss/releases.rss`;
const IPHONE_MENU: Telegram.InlineKeyboardButton = { text: '‹ Góc iPhone', callback_data: 'toolkit:ios_lab' };
const numberFormat = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 });

interface StoreApp {
    trackId: number;
    trackName: string;
    minimumOsVersion?: string;
    currentVersionReleaseDate?: string;
    formattedPrice?: string;
    sellerName?: string;
    fileSizeBytes?: string;
    version?: string;
}

async function storeResults(method: 'search' | 'lookup', params: Record<string, string>): Promise<StoreApp[]> {
    const url = new URL(`https://itunes.apple.com/${method}`);
    url.search = new URLSearchParams({ ...params, country: 'VN', entity: 'software' }).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
        throw new Error('App Store catalogue unavailable');
    }
    const data = (await response.json()) as { results?: StoreApp[] };
    return (data.results ?? []).filter(app => Number.isSafeInteger(app.trackId) && typeof app.trackName === 'string');
}

function storeLink(app: StoreApp): string {
    return `https://apps.apple.com/vn/app/id${app.trackId}`;
}

function shortName(app: StoreApp): string {
    return Array.from(app.trackName).slice(0, 52).join('');
}

function showIosCard(sender: MessageSender, text: string, buttons: Telegram.InlineKeyboardButton[][] = []) {
    return sender.sendRawMessage({
        chat_id: sender.context.chat_id,
        text,
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [...buttons, [IPHONE_MENU]] },
    });
}

export async function searchIosApps(sender: MessageSender, query: string) {
    const apps = (await storeResults('search', { term: query.slice(0, 100), limit: '5' })).slice(0, 5);
    if (!apps.length) {
        return showIosCard(
            sender,
            'App Store Việt Nam chưa tìm thấy app này. Bạn thử tên tiếng Anh hoặc tên nhà phát triển nhé.',
        );
    }
    const lines = apps.map(app => {
        const price = app.formattedPrice === 'Free' ? 'Tải miễn phí' : app.formattedPrice;
        const ios = app.minimumOsVersion ? `iOS ${app.minimumOsVersion} trở lên` : '';
        return [`• ${shortName(app)} (ID ${app.trackId})`, price, ios].filter(Boolean).join(' · ');
    });
    return showIosCard(
        sender,
        `🔎 App Store Việt Nam\n\n${lines.join('\n\n')}\n\nDùng /checkapp ID 17.6 để so yêu cầu iOS của app với máy bạn.`,
        apps.map(app => [{ text: shortName(app), url: storeLink(app) }]),
    );
}

function parseAppId(value: string | undefined): string | null {
    if (value && /^\d{6,13}$/.test(value)) {
        return value;
    }
    const url = URL.parse(value ?? '');
    if (
        !url ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.port ||
        !['apps.apple.com', 'itunes.apple.com'].includes(url.hostname)
    ) {
        return null;
    }
    return /\/app\/(?:[^/]+\/)?(?:id)?(\d{6,13})\/?$/.exec(url.pathname)?.[1] ?? null;
}

const IOS_VERSION = /^\d{1,2}(?:\.\d{1,2}){0,2}$/;

function meetsMinimum(version: string, minimum: string): boolean {
    const number = (value: string) => {
        const [major = 0, minor = 0, patch = 0] = value.split('.').map(Number);
        return major * 10_000 + minor * 100 + patch;
    };
    return number(version) >= number(minimum);
}

export async function inspectIosApp(sender: MessageSender, input: string) {
    const [rawId, ios, ...rest] = input.split(/\s+/);
    const id = parseAppId(rawId);
    if (!id || rest.length || (ios && !IOS_VERSION.test(ios))) {
        return showIosCard(
            sender,
            'Gõ /checkapp kèm link App Store hoặc ID app. Bạn có thể thêm phiên bản máy, ví dụ /checkapp 1523682319 17.6.',
        );
    }
    const app = (await storeResults('lookup', { id })).find(item => String(item.trackId) === id);
    if (!app) {
        return showIosCard(sender, 'App Store Việt Nam chưa trả thông tin cho ID này.');
    }
    const lines = [
        `📱 ${shortName(app)}`,
        app.sellerName && `Nhà phát triển · ${app.sellerName.slice(0, 100)}`,
        app.version && `Phiên bản app · ${app.version}`,
        app.minimumOsVersion && `iOS tối thiểu · ${app.minimumOsVersion}`,
    ].filter(Boolean);
    const size = Number(app.fileSizeBytes);
    if (Number.isFinite(size) && size > 0) {
        lines.push(`Dung lượng gói · khoảng ${numberFormat.format(size / 1_000_000)} MB`);
    }
    const date = app.currentVersionReleaseDate?.slice(0, 10);
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
        lines.push(`Bản này đăng ngày · ${date}`);
    }
    if (ios && app.minimumOsVersion && IOS_VERSION.test(app.minimumOsVersion)) {
        lines.push(
            meetsMinimum(ios, app.minimumOsVersion)
                ? `iOS ${ios} đáp ứng phiên bản tối thiểu. Mở App Store để xem app hỗ trợ mẫu máy nào.`
                : `iOS ${ios} thấp hơn yêu cầu ${app.minimumOsVersion} của bản app này.`,
        );
    }
    return showIosCard(sender, lines.join('\n\n'), [[{ text: 'Mở app trên App Store VN', url: storeLink(app) }]]);
}

interface AppleRelease {
    platform: 'iOS' | 'iPadOS';
    title: string;
    preview: boolean;
    url: string;
    publishedAt: number;
}

function rssField(item: string, name: 'title' | 'link' | 'pubDate'): string {
    const value = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item)?.[1]?.trim() ?? '';
    return value.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1').trim();
}

function releaseEntries(xml: string): AppleRelease[] {
    const results: AppleRelease[] = [];
    for (const item of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
        const title = rssField(item[1], 'title');
        const platform = /^(iOS|iPadOS) \d/.exec(title)?.[1] as AppleRelease['platform'] | undefined;
        const url = URL.parse(rssField(item[1], 'link'));
        const publishedAt = Date.parse(rssField(item[1], 'pubDate'));
        if (
            platform &&
            url?.protocol === 'https:' &&
            url.hostname === 'developer.apple.com' &&
            url.pathname.startsWith('/news/releases/') &&
            Number.isFinite(publishedAt)
        ) {
            results.push({
                platform,
                title,
                url: url.href,
                publishedAt,
                preview: /\b(beta|RC)\b|release candidate/i.test(title),
            });
        }
    }
    return results.sort((a, b) => b.publishedAt - a.publishedAt);
}

export async function recentIosReleases(sender: MessageSender) {
    const response = await fetch(APPLE_RELEASE_FEED, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
        return showIosCard(
            sender,
            'Mình chưa đọc được bảng phát hành của Apple. Bạn có thể mở nguồn chính thức bên dưới.',
            [[{ text: 'Xem Apple Developer Releases', url: APPLE_RELEASES }]],
        );
    }
    const releases = releaseEntries(await response.text());
    const date = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' });
    const lines = ['🆕 iOS và iPadOS gần đây trên Apple Developer'];
    const buttons: Telegram.InlineKeyboardButton[][] = [];
    for (const preview of [false, true]) {
        const found = (['iOS', 'iPadOS'] as const)
            .map(platform => releases.find(release => release.platform === platform && release.preview === preview))
            .filter((release): release is AppleRelease => release !== undefined);
        if (found.length) {
            lines.push(preview ? '🧪 Bản thử nghiệm hoặc RC' : '📦 Bản phát hành');
            for (const release of found) {
                lines.push(`• ${release.title} · ${date.format(release.publishedAt)}`);
                buttons.push([{ text: release.title, url: release.url }]);
            }
        }
    }
    if (!buttons.length) {
        lines.push('Feed hiện chưa có bản iOS hoặc iPadOS để hiển thị.');
    }
    lines.push('Trên iPhone, vào Cài đặt → Cài đặt chung → Cập nhật phần mềm để xem bản dành cho máy của bạn.');
    buttons.push([{ text: 'Xem danh sách đầy đủ của Apple', url: APPLE_RELEASES }]);
    return showIosCard(sender, lines.join('\n\n'), buttons);
}

export function inspectIosLink(sender: MessageSender, input: string) {
    const url = URL.parse(input);
    if (
        !url ||
        !['https:', 'http:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        input.length > 1400 ||
        url.href.length > 3000 ||
        /\s/.test(input)
    ) {
        return showIosCard(
            sender,
            'Dùng /linkios kèm một đường dẫn http hoặc https. Ví dụ /linkios https://apps.apple.com/vn/app/id1523682319',
        );
    }
    let kind = 'Trang web';
    if (url.protocol === 'https:' && !url.port) {
        if (parseAppId(url.href)) {
            kind = 'Liên kết App Store';
        } else if (url.hostname === 'testflight.apple.com' && /^\/join\/[a-z0-9]+\/?$/i.test(url.pathname)) {
            kind = 'Lời mời vào bản beta TestFlight';
        } else if (
            ['www.icloud.com', 'icloud.com'].includes(url.hostname) &&
            /^\/shortcuts\/[a-f0-9]{32}\/?$/i.test(url.pathname)
        ) {
            kind = 'Liên kết chia sẻ Phím tắt iCloud';
        }
    }
    const tracking = new Set(['fbclid', 'gclid', 'igshid', 'msclkid', 'mc_cid', 'mc_eid']);
    const originalQuery = url.search.slice(1);
    const cleanedQuery = originalQuery
        .split('&')
        .filter(part => {
            const key = new URLSearchParams(part).keys().next().value?.toLowerCase() ?? '';
            return !key.startsWith('utm_') && !tracking.has(key);
        })
        .join('&');
    if (cleanedQuery !== originalQuery) {
        url.search = cleanedQuery;
    }
    return showIosCard(
        sender,
        `🔗 ${kind}\nTên miền · ${url.host}\n\n${cleanedQuery === originalQuery ? 'Đường dẫn' : 'Đường dẫn đã bỏ tham số theo dõi'}\n${url.href}`,
    );
}
