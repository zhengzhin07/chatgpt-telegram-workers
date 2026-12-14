import type * as Telegram from 'telegram-bot-api-types';
import { ENV, normalizeConfig } from '@chatgpt-telegram-workers/config';
import { expect, it, vi } from 'vitest';
import { WorkerContext } from '../context';
import { chatWithMessage } from './index';

it('starts with streamed answer text and reads the rest while Telegram handles the first send', async () => {
    const original = { config: ENV.CONFIG, database: ENV.DATABASE, token: ENV.TELEGRAM_TOKEN };
    const token = '123:TEST';
    const first = 'Mình có thể giải thích từng bước. ';
    const rest = 'Bạn cứ hỏi thêm nếu cần nhé.';
    const put = vi.fn(async (_key: string, _value: string) => {});
    const firstSend = Promise.withResolvers<Response>();
    const requests: { method: string; text: string }[] = [];
    ENV.CONFIG = normalizeConfig({
        chatProviders: [
            {
                id: 'test',
                protocol: 'chat-completions',
                baseUrl: 'https://ai.example/v1',
                model: 'test',
                apiKey: 'test',
            },
        ],
    });
    ENV.TELEGRAM_TOKEN = token;
    ENV.DATABASE = { get: async () => '[]', put, delete: async () => {} };
    vi.stubGlobal('fetch', async (url: string, request: RequestInit) => {
        const method = url.split('/').at(-1) || '';
        if (method === 'completions') {
            const events = [first, rest].map(
                content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
            );
            return new Response(events.join('') + 'data: [DONE]\n\n', {
                headers: { 'Content-Type': 'text/event-stream' },
            });
        }
        const { text } = JSON.parse(String(request.body));
        if (method === 'sendMessage' || method === 'editMessageText') {
            requests.push({ method, text });
        }
        return method === 'sendMessage' ? firstSend.promise : Response.json({ ok: true, result: { message_id: 20 } });
    });

    const message: Telegram.Message = {
        chat: { id: 1, type: 'private', first_name: 'Bạn' },
        message_id: 10,
        date: 0,
        text: 'Giải thích giúp mình',
    };
    const context = WorkerContext.from(token, { update_id: 1, message });
    const reply = chatWithMessage(message, { role: 'user', content: message.text! }, context, null);
    try {
        await vi.waitFor(() => expect(put).toHaveBeenCalled());
        expect(JSON.parse(put.mock.calls[0][1]).at(-1)).toEqual({ role: 'assistant', content: first + rest });
        expect(requests).toEqual([{ method: 'sendMessage', text: first }]);
        firstSend.resolve(Response.json({ ok: true, result: { message_id: 20 } }));
        await expect(reply).resolves.toHaveProperty('ok', true);
        expect(requests).toEqual([
            { method: 'sendMessage', text: first },
            { method: 'editMessageText', text: first + rest },
        ]);
    } finally {
        firstSend.resolve(Response.json({ ok: true, result: { message_id: 20 } }));
        await reply;
        ENV.CONFIG = original.config;
        ENV.DATABASE = original.database;
        ENV.TELEGRAM_TOKEN = original.token;
        vi.unstubAllGlobals();
    }
});
