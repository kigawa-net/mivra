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
  AWS_REGION: string;
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  SES_CONFIGURATION_SET?: string;
}

export default {
  /** Every minute: enqueue send jobs whose scheduled time has arrived. */
  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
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
