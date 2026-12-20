import type { ComposeDraft } from './components/Compose';
import type { DraftMail, MessageDetails, SendAttachment } from './api/client';

/** The stored text/HTML bodies of a message, as the composer loads them. */
export interface StoredBody {
  text: string;
  html?: string;
}

/**
 * Rebuilds an editable draft from a stored message: the same From/To/Cc/Bcc, subject
 * and body. Threading headers are only carried over when asked for, so a plain copy
 * (a sent message re-used for another recipient) goes out as a new message.
 */
export function draftFromMessage(
  details: MessageDetails,
  body: StoredBody,
  options: { fallbackFrom: string; inReplyTo?: string | null; attachments?: SendAttachment[] } = { fallbackFrom: '' },
): DraftMail {
  const addressesOf = (type: string) => details.addresses
    .filter((address) => address.type === type)
    .map((address) => address.address);
  const from = details.addresses.find((address) => address.type === 'from')?.address ?? options.fallbackFrom;
  const attachments = options.attachments ?? [];
  return {
    from,
    to: addressesOf('to'),
    cc: addressesOf('cc'),
    bcc: addressesOf('bcc'),
    subject: details.message.subject ?? '',
    text: body.text,
    ...(body.html ? { html: body.html } : {}),
    ...(options.inReplyTo ? { inReplyTo: options.inReplyTo } : {}),
    ...(attachments.length ? { attachments } : {}),
  };
}

/** The composer's address fields are comma-separated strings; the API takes lists. */
export function composeDraftFrom(draft: DraftMail): ComposeDraft {
  return {
    from: draft.from,
    to: draft.to.join(', '),
    cc: draft.cc.join(', '),
    ...(draft.bcc?.length ? { bcc: draft.bcc.join(', ') } : {}),
    subject: draft.subject,
    text: draft.text,
    ...(draft.html ? { html: draft.html } : {}),
    ...(draft.attachments?.length ? { attachments: draft.attachments } : {}),
    ...(draft.inReplyTo ? { inReplyTo: draft.inReplyTo } : {}),
  };
}
