import { describe, expect, it } from 'vitest';
import { validateWebhookUrl, WEBHOOK_EVENT_OPTIONS } from './WorkflowSettings';

describe('validateWebhookUrl', () => {
  it('accepts an https URL and normalizes it', () => {
    const result = validateWebhookUrl('  https://n8n.example.com/webhook/mivra ');
    expect(result).toEqual({ url: 'https://n8n.example.com/webhook/mivra' });
  });

  it('accepts http for local testing', () => {
    expect(validateWebhookUrl('http://localhost:5678/webhook')).toEqual({
      url: 'http://localhost:5678/webhook',
    });
  });

  it('keeps the path, query and port intact', () => {
    const result = validateWebhookUrl('https://hooks.example.com:8443/a/b?x=1');
    expect(result).toEqual({ url: 'https://hooks.example.com:8443/a/b?x=1' });
  });

  it('rejects an empty value', () => {
    expect(validateWebhookUrl('   ')).toHaveProperty('error');
  });

  it('rejects a relative or malformed value', () => {
    expect(validateWebhookUrl('/webhook')).toHaveProperty('error');
    expect(validateWebhookUrl('n8n.example.com/hook')).toHaveProperty('error');
  });

  it('rejects non-http protocols', () => {
    expect(validateWebhookUrl('ftp://example.com/hook')).toHaveProperty('error');
    expect(validateWebhookUrl('javascript:alert(1)')).toHaveProperty('error');
  });
});

describe('WEBHOOK_EVENT_OPTIONS', () => {
  it('covers every event the server accepts', () => {
    expect(WEBHOOK_EVENT_OPTIONS.map((option) => option.value)).toEqual([
      'message.received', 'message.sent', 'message.bounced', 'message.complained',
    ]);
  });
});
