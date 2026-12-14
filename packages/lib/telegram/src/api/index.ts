import type * as Telegram from 'telegram-bot-api-types';
import { DEFAULT_API_DOMAIN, getTelegramConfig } from '../transport';

type MessageSent = (chatId: number, messageId: number) => void;
type MessageDestination = Pick<Telegram.SendMessageParams, 'chat_id' | 'message_thread_id' | 'reply_parameters'>;
type BeforeMessageSent = (destination: MessageDestination) => Promise<void>;

class APIClientBase {
    readonly token: string;
    readonly baseURL: string;

    constructor(
        token: string,
        baseURL?: string,
        private readonly onMessageSent?: MessageSent,
        private readonly beforeMessageSent?: BeforeMessageSent,
    ) {
        this.token = token;
        const domain = baseURL || getTelegramConfig().apiDomain || DEFAULT_API_DOMAIN;
        this.baseURL = domain.replace(/\/+$/, '');
        this.request = this.request.bind(this);
        this.requestJSON = this.requestJSON.bind(this);
    }

    private uri(method: Telegram.BotMethod): string {
        return `${this.baseURL}/bot${this.token}/${method}`;
    }

    private jsonRequest<T>(method: Telegram.BotMethod, params: T): Promise<Response> {
        return fetch(this.uri(method), {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(params),
        });
    }

    private formDataRequest<T>(method: Telegram.BotMethod, params: T): Promise<Response> {
        const formData = new FormData();
        for (const key in params) {
            const value = params[key];
            if (value === undefined) {
                continue;
            }
            if (value instanceof File) {
                formData.append(key, value, value.name);
            } else if (value instanceof Blob) {
                formData.append(key, value, 'blob');
            } else if (typeof value === 'string') {
                formData.append(key, value);
            } else {
                formData.append(key, JSON.stringify(value));
            }
        }
        return fetch(this.uri(method), {
            method: 'POST',
            body: formData,
        });
    }

    async request<T>(method: Telegram.BotMethod, params: T): Promise<Response> {
        const chatId = (params as { chat_id?: number } | undefined)?.chat_id;
        const sendsMessage =
            typeof chatId === 'number' &&
            ((method.startsWith('send') && method !== 'sendChatAction') ||
                method.startsWith('copyMessage') ||
                method.startsWith('forwardMessage'));
        let payload = params;
        if (sendsMessage && this.beforeMessageSent) {
            const destination = { ...params } as T & MessageDestination;
            await this.beforeMessageSent(destination);
            payload = destination;
        }
        const multipart = Object.values(payload ?? {}).some(value => value instanceof Blob);
        const response = await (multipart ? this.formDataRequest(method, payload) : this.jsonRequest(method, payload));
        if (this.onMessageSent && response.ok && sendsMessage) {
            const receipt = (await response
                .clone()
                .json()
                .catch(() => null)) as {
                ok?: boolean;
                result?: { message_id?: number } | { message_id?: number }[];
            } | null;
            if (receipt?.ok) {
                const messages = Array.isArray(receipt.result) ? receipt.result : [receipt.result];
                for (const message of messages) {
                    const id = message?.message_id;
                    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
                        this.onMessageSent(chatId, id);
                    }
                }
            }
        }
        return response;
    }

    async requestJSON<T, R>(method: Telegram.BotMethod, params: T): Promise<R> {
        return this.request(method, params).then(res => res.json() as R);
    }
}

export type TelegramBotAPI = APIClientBase & Telegram.AllBotMethods;

export function createTelegramBotAPI(
    token: string,
    baseURL?: string,
    onMessageSent?: MessageSent,
    beforeMessageSent?: BeforeMessageSent,
): TelegramBotAPI {
    const client = new APIClientBase(token, baseURL, onMessageSent, beforeMessageSent);
    return new Proxy(client, {
        get(target, prop, receiver) {
            if (prop in target) {
                return Reflect.get(target, prop, receiver);
            }
            return (...args: any[]) => {
                if (typeof prop === 'string' && prop.endsWith('WithReturns')) {
                    const method = prop.slice(0, -11) as Telegram.BotMethod;
                    return Reflect.apply(target.requestJSON, target, [method, ...args]);
                }
                return Reflect.apply(target.request, target, [prop as Telegram.BotMethod, ...args]);
            };
        },
    }) as TelegramBotAPI;
}
