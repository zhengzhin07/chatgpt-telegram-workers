import { createTelegramBotAPI, type TikTokDownloadJob } from '@chatgpt-telegram-workers/core';
import { botGroupServices, type AlarmState, type WorkerBindings } from './bot-group-services';
import { ApifyTikTok, type ApifyTikTokRun } from './tiktok-apify';

const POLL_MS = 8000;
const TERMINAL = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT']);
const JOB_KEY = 'download';

type ActiveJob = {
    phase: 'queued' | 'poll' | 'cleanup';
    request: TikTokDownloadJob;
    deadline: number;
    run?: ApifyTikTokRun;
    cleanupFailures: number;
    stopRun?: boolean;
};
type Job = ActiveJob | { phase: 'done' };

export class TikTokApifyJob {
    constructor(
        private readonly state: AlarmState,
        private readonly env: WorkerBindings,
    ) {}

    async fetch(request: Request): Promise<Response> {
        if (!this.env.TIKTOK_APIFY_TOKEN?.trim()) return new Response(null, { status: 503 });
        const storage = this.state.storage;
        if (!(await storage.get<Job>(JOB_KEY))) {
            const job: ActiveJob = {
                phase: 'queued',
                request: (await request.json()) as TikTokDownloadJob,
                deadline: Date.now() + 120_000,
                cleanupFailures: 0,
            };
            await storage.setAlarm(Date.now());
            await storage.put(JOB_KEY, job);
        }
        return new Response(null, { status: 204 });
    }

    async alarm(): Promise<void> {
        const storage = this.state.storage;
        const job = await storage.get<Job>(JOB_KEY);
        if (!job) return;
        if (job.phase === 'done') {
            await storage.delete(JOB_KEY);
            return;
        }
        const token = this.env.TIKTOK_APIFY_TOKEN?.trim();
        if (!token) throw new Error('Apify token is unavailable');
        const apify = new ApifyTikTok(token);

        if (job.phase === 'queued') {
            // Persist a watchdog before making a non-idempotent Actor start request.
            job.phase = 'cleanup';
            await storage.put(JOB_KEY, job);
            await storage.setAlarm(Date.now() + 30_000);
            try {
                job.run = await apify.start(job.request.source, job.request.videoId);
            } catch {
                await this.reply(job.request);
                await this.cleanup(apify, job);
                return;
            }
            job.phase = 'poll';
            await storage.put(JOB_KEY, job);
            await storage.setAlarm(Date.now() + POLL_MS);
            return;
        }

        if (job.phase === 'poll' && job.run) {
            const status = await apify.status(job.run).catch(() => undefined);
            const terminal = !!status && TERMINAL.has(status);
            if (!terminal && Date.now() < job.deadline) {
                await storage.setAlarm(Date.now() + POLL_MS);
                return;
            }
            // A retried alarm must clean up instead of sending the same Telegram message again.
            job.phase = 'cleanup';
            job.stopRun = !terminal;
            await storage.put(JOB_KEY, job);
            await storage.setAlarm(Date.now() + 30_000);
            try {
                const file =
                    status === 'SUCCEEDED'
                        ? await apify.video(job.run, job.request.videoId).catch(() => undefined)
                        : undefined;
                await this.reply(job.request, file);
            } finally {
                await this.cleanup(apify, job);
            }
            return;
        }

        await this.cleanup(apify, job);
    }

    private async reply(job: TikTokDownloadJob, file?: File): Promise<void> {
        const token = this.env.TELEGRAM_TOKEN?.trim();
        if (!token) return;
        const api = createTelegramBotAPI(token, job.apiDomain);
        const destination = { chat_id: job.chatId, message_thread_id: job.threadId };
        const text = `Ui, nguồn tải dự phòng chưa gửi được video này. Em giữ link lại để anh thử lại nha~\n\n${job.caption}`;
        const sendFailure = () =>
            api.sendMessage({ ...destination, text, link_preview_options: { is_disabled: true } });
        try {
            let response = file
                ? await api.sendVideo({ ...destination, video: file, supports_streaming: true, caption: job.caption })
                : await sendFailure();
            let sentVideo = !!file;
            if (file && [400, 413, 415].includes(response.status)) {
                await response.body?.cancel();
                response = await sendFailure();
                sentVideo = false;
            }
            const result = (await response.json()) as { ok?: boolean; result?: { message_id?: number } };
            if (!response.ok || !result.ok) return;
            const replyId = result.result?.message_id;
            if (job.group && replyId) {
                await botGroupServices(this.env).scheduleGroupReplyDeletion?.({
                    chatId: job.chatId,
                    messageId: replyId,
                    apiDomain: job.apiDomain,
                    deleteAt: Date.now() + 60_000,
                });
            }
            if (sentVideo && job.replaceInput)
                await api.deleteMessage({ chat_id: job.chatId, message_id: job.messageId });
        } catch {
            console.warn('Could not complete TikTok delivery with Telegram');
        }
    }

    private async cleanup(apify: ApifyTikTok, job: ActiveJob): Promise<void> {
        const storage = this.state.storage;
        try {
            if (job.run && job.stopRun) {
                const status = await apify.status(job.run);
                if (!TERMINAL.has(status)) {
                    if (status !== 'ABORTING') await apify.abort(job.run);
                    throw new Error('Apify run is still active');
                }
            }
            if (job.run) await apify.clean(job.run);
        } catch {
            job.cleanupFailures++;
            if (job.cleanupFailures >= 8) console.warn('Apify temporary store cleanup still pending');
            job.phase = 'cleanup';
            await storage.put(JOB_KEY, job);
            await storage.setAlarm(Date.now() + Math.min(3600_000, POLL_MS * 2 ** Math.min(job.cleanupFailures, 9)));
            return;
        }
        await storage.put(JOB_KEY, { phase: 'done' } satisfies Job);
        await storage.setAlarm(Date.now() + 24 * 60 * 60_000);
    }
}
