/**
 * Sender Worker - Amazon SES API v2 delivery with SigV4 signing
 */

import { queries, type SendJobRow } from '@mivra/database';
import { generateUuidV7, type SendQueueMessage } from '@mivra/domain';
import { notifySendEvent } from '@mivra/workflow';
import { StorageKeys, getR2ObjectText } from '@mivra/storage';
import { sendViaSesApiV2 } from './ses.js';

export interface Env {
  DB: D1Database;
  MAIL_STORAGE: R2Bucket;
  /** Producer used by the cron to enqueue due scheduled sends. */
  SEND_QUEUE: Queue<SendQueueMessage>;
  ENVIRONMENT: string;
  /** Origin used to build `links` in webhook payloads. */
  PUBLIC_BASE_URL?: string;
  /** Discord webhook for the hourly send-health report. Unset = no reporting. */
  NOTIFY_WEBHOOK?: string;
  AWS_REGION: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  SES_CONFIGURATION_SET?: string;
}

/** The every-minute cron also fires the health report on this UTC minute. */
const HEALTH_MINUTE = 0;
/** A failure is reported for the hour it happened, so each one alerts once. */
const FAILED_WINDOW_MS = 60 * 60 * 1000;
/** `queued` / `sending` older than this is not going to finish on its own. */
const STUCK_AFTER_MS = 30 * 60 * 1000;
/** Discord rejects content over 2000 characters. */
const MAX_ALERT_CHARS = 1900;

export default {
  /**
   * Every minute: enqueue send jobs whose scheduled time has arrived, and on the
   * hour also report anything that failed or got stuck.
   */
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    if (new Date(controller.scheduledTime).getUTCMinutes() === HEALTH_MINUTE) {
      ctx.waitUntil(reportSendHealth(env));
    }

    const now = new Date().toISOString();
    const due = await queries.listDueScheduledSendJobs(env.DB, now, 50);
    for (const job of due) {
      const claimed = await queries.claimScheduledSendJob(env.DB, job.id, now);
      if (!claimed) continue;
      try {
        await env.SEND_QUEUE.send({
          sendJobId: job.id,
          tenantId: job.tenant_id,
          mailboxId: job.mailbox_id,
          clientRequestId: job.client_request_id,
          queuedAt: job.scheduled_at ?? now,
        });
      } catch (error) {
        console.error(JSON.stringify({
          event: 'scheduled_enqueue_failed',
          sendJobId: job.id,
          error: error instanceof Error ? error.message : String(error),
        }));
        await queries.releaseScheduledSendJob(env.DB, job.id).catch(() => {});
      }
    }
  },

  async queue(
    batch: MessageBatch<SendQueueMessage>,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    for (const msg of batch.messages) {
      const { sendJobId } = msg.body;

      try {
        const job = await queries.findSendJobById(env.DB, sendJobId);
        if (!job) {
          console.warn(JSON.stringify({ event: 'send_job_not_found', sendJobId }));
          msg.ack();
          continue;
        }

        // Prevent duplicate execution if already delivered or accepted
        if (job.status === 'accepted_by_ses') {
          msg.ack();
          continue;
        }

        // A scheduled job should not be delivered before its time. If it was
        // enqueued early (or duplicated), release it for the cron to retry.
        if (job.scheduled_at && job.scheduled_at > new Date().toISOString()) {
          await queries.releaseScheduledSendJob(env.DB, job.id);
          msg.ack();
          continue;
        }

        // Transition status to sending
        await queries.updateSendJobStatus(env.DB, sendJobId, 'sending');

        // Deliver outbound email via Amazon SES API v2
        const sesMessageId = await deliverViaSes(job, env);

        // Update send job record with SES message ID
        await queries.updateSendJobStatus(env.DB, sendJobId, 'accepted_by_ses', sesMessageId);

        // Record delivery accepted event
        const now = new Date().toISOString();
        await queries.insertDeliveryEvent(env.DB, {
          id: generateUuidV7(),
          send_job_id: sendJobId,
          type: 'delivered',
          payload_json: JSON.stringify({ sesMessageId, acceptedAt: now }),
          occurred_at: now,
          created_at: now,
        });

        // `message.sent` webhook. Best effort and off the critical path: a slow
        // or dead endpoint must never fail, retry, or delay the send.
        ctx.waitUntil(notifyMessageSent(env, job, sesMessageId));

        msg.ack();
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : 'Unknown SES delivery error';
        console.error(JSON.stringify({ event: 'send_job_failed', sendJobId, error: errorMsg }));
        try {
          await queries.updateSendJobStatus(env.DB, sendJobId, 'failed', null, errorMsg);
        } catch (statusError) {
          console.error(JSON.stringify({
            event: 'send_job_status_update_failed',
            sendJobId,
            error: statusError instanceof Error ? statusError.message : String(statusError),
          }));
        } finally {
          msg.retry();
        }
      }
    }
  },
};

/**
 * Fire the `message.sent` webhook for a job SES accepted.
 *
 * Resolves even when a lookup or the delivery fails, so the queue consumer's
 * `waitUntil` never turns into an unhandled rejection.
 */
async function notifyMessageSent(env: Env, job: SendJobRow, sesMessageId: string): Promise<void> {
  try {
    const mailbox = await queries.findMailboxById(env.DB, job.mailbox_id);
    if (!mailbox) return;
    const context = await queries.getSendJobMessageContext(env.DB, job.sent_message_id ?? null);
    await notifySendEvent({
      db: env.DB,
      event: 'message.sent',
      tenantId: job.tenant_id,
      mailbox: { id: mailbox.id, address: mailbox.address },
      send: { id: job.id, status: 'accepted_by_ses', sesMessageId, error: null },
      message: {
        id: job.sent_message_id ?? null,
        subject: context.subject,
        to: context.to,
        queuedAt: job.created_at,
      },
      baseUrl: env.PUBLIC_BASE_URL ?? '',
      allowInsecure: env.ENVIRONMENT !== 'production',
    });
  } catch (error) {
    console.error(JSON.stringify({
      event: 'workflow_send_notify_failed',
      sendJobId: job.id,
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

/**
 * Hourly "is sending still working?" report, posted to the Discord webhook the
 * backup already uses.
 *
 * The window is what keeps it stateless: a failure alerts in the hour it
 * happened and then goes quiet, while a stuck job keeps alerting until it moves.
 * Never throws — a failing query or an unreachable webhook must not kill the cron.
 */
async function reportSendHealth(env: Env): Promise<void> {
  if (!env.NOTIFY_WEBHOOK?.trim()) return;
  try {
    const now = Date.now();
    const failed = await env.DB.prepare(
      "SELECT id, error_message, updated_at FROM send_jobs WHERE status = 'failed' AND updated_at >= ? ORDER BY updated_at DESC LIMIT 5"
    )
      .bind(new Date(now - FAILED_WINDOW_MS).toISOString())
      .all<{ id: string; error_message: string | null; updated_at: string }>();
    const stuck = await env.DB.prepare(
      "SELECT id, status, updated_at FROM send_jobs WHERE status IN ('queued', 'sending') AND updated_at < ? ORDER BY updated_at ASC LIMIT 5"
    )
      .bind(new Date(now - STUCK_AFTER_MS).toISOString())
      .all<{ id: string; status: string; updated_at: string }>();

    const lines: string[] = [];
    if (failed.results.length > 0) {
      lines.push(`⚠️ 送信が ${failed.results.length} 件失敗しました（直近 1 時間）`);
      const latest = failed.results[0]?.error_message;
      if (latest) lines.push(`最新: ${latest.slice(0, 400)}`);
      lines.push('復旧手順: docs/operations/README.md「Recovering from a send failure」');
    }
    if (stuck.results.length > 0) {
      lines.push(`⚠️ 送信が ${stuck.results.length} 件、30 分以上 queued/sending のままです`);
      lines.push(stuck.results.map((job) => `${job.status} ${job.id}`).join('\n'));
    }
    if (lines.length === 0) return;

    await postAlert(env, lines.join('\n'));
    console.log(JSON.stringify({
      event: 'send_health_alert',
      failed: failed.results.length,
      stuck: stuck.results.length,
    }));
  } catch (error) {
    console.error(JSON.stringify({
      event: 'send_health_check_failed',
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

/** POST one alert to the Discord webhook. Best effort; never throws. */
async function postAlert(env: Env, content: string): Promise<void> {
  const url = env.NOTIFY_WEBHOOK?.trim();
  if (!url) return;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: content.slice(0, MAX_ALERT_CHARS) }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`webhook responded ${response.status}`);
  } catch (error) {
    console.error(JSON.stringify({
      event: 'send_health_alert_failed',
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}

/**
 * Amazon SES API v2 delivery handler with SigV4 signing.
 */
async function deliverViaSes(
  job: SendJobRow,
  env: Env
): Promise<string> {
  // Check if we have AWS credentials for real SES delivery
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
    console.warn(JSON.stringify({ event: 'ses_credentials_missing', sendJobId: job.id }));
    // Return a simulated SES message ID for testing
    return `ses-${job.id.slice(0, 8)}-${Date.now()}`;
  }

  try {
    // Get raw MIME message from R2
    const key = StorageKeys.outboundRawMessage(job.tenant_id, job.id);
    const rawMime = await getR2ObjectText(env.MAIL_STORAGE, key);
    if (rawMime === null) {
      throw new Error(`Outbound raw MIME not found: ${key}`);
    }

    // Sign and send via Amazon SES API v2
    const sesMessageId = await sendViaSesApiV2(
      env.AWS_REGION,
      env.AWS_ACCESS_KEY_ID,
      env.AWS_SECRET_ACCESS_KEY,
      rawMime,
      env.SES_CONFIGURATION_SET
    );

    return sesMessageId;
  } catch (error) {
    throw new Error(`SES delivery failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
