export interface JsonObject {
  [key: string]: unknown;
}

/** SNS HTTP notification. Message contains the JSON-encoded SES event. */
export interface SnsNotification {
  Type: 'Notification';
  Message: string;
  MessageId: string;
  TopicArn: string;
  Timestamp: string;
  Subject?: string;
  SignatureVersion?: string;
  Signature?: string;
  SigningCertURL?: string;
}

/** Configuration Set event; optional fields vary by event and recipient. */
export interface SesEvent {
  eventType: string;
  mail: {
    messageId: string;
    timestamp: string;
    source: string;
    destination: string[];
  };
  delivery?: {
    timestamp: string;
    processingTimeMillis?: number;
    recipients: string[];
    smtpResponse?: string;
  };
  bounce?: {
    bounceType: string;
    bounceSubType: string;
    bouncedRecipients: Array<{
      emailAddress: string;
      action?: string;
      status?: string;
      diagnosticCode?: string;
    }>;
    timestamp: string;
    feedbackId?: string;
  };
  complaint?: {
    timestamp: string;
    complainedRecipients: Array<{ emailAddress: string }>;
    complaintSubType?: string;
    complaintFeedbackType?: string;
  };
  click?: {
    timestamp: string;
    userAgent?: string;
    ipAddress?: string;
    link?: string;
    linkTags?: Record<string, string[]>;
  };
  open?: {
    timestamp: string;
    userAgent?: string;
    ipAddress?: string;
  };
  reject?: {
    reason: string;
    timestamp?: string;
  };
}

export interface SesWebhookEvent {
  version: string;
  event: SesEvent;
}

/** SES inbound receipt notifications are distinct from sending events. */
export interface SesNotification {
  Records: Array<{
    eventVersion: string;
    ses: {
      mail: SesEvent['mail'];
      receipt: {
        timestamp: string;
        receivingAccountId: string;
        recipients: string[];
        processingTimeMillis: number;
        action: { type: string; topicArn?: string };
      };
    };
  }>;
}
