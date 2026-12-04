/**
 * Conservative HTML handling for outbound mail and drafts.
 *
 * The composer produces a small, known subset of HTML. Everything else is
 * dropped here (tags, attributes, event handlers, dangerous URL schemes) so a
 * draft can be rendered back into the editor and an outbound message never
 * carries active content. This is intentionally an allowlist, not a filter.
 */

export const MAX_HTML_LENGTH = 512 * 1024;

const ALLOWED_TAGS = new Set([
  'p', 'br', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del',
  'ul', 'ol', 'li', 'blockquote', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'pre', 'code',
]);

const VOID_TAGS = new Set(['br', 'hr']);

const DANGEROUS = 'script|style|iframe|object|embed|form|input|button|textarea|select|option|link|meta|base|svg|math|template|noscript|frame|frameset|applet';

const ALLOWED_TAG_PATTERN = 'p|br|div|span|b|strong|i|em|u|s|strike|del|ul|ol|li|blockquote|a|h[1-6]|hr|pre|code';

/** Sanitize composer HTML down to the allowlist above. */
export function sanitizeEmailHtml(input: string): string {
  if (!input) return '';
  let html = input.slice(0, MAX_HTML_LENGTH);

  // Remove dangerous elements together with their content (e.g. <script>…</script>).
  html = html.replace(new RegExp(`<\\s*(${DANGEROUS})\\b[\\s\\S]*?<\\s*\\/\\s*\\1\\s*>`, 'gi'), '');
  // Remove any remaining opening/closing/self-closing dangerous tags.
  html = html.replace(new RegExp(`<\\s*\\/?\\s*(${DANGEROUS})\\b[^>]*>`, 'gi'), '');
  // Comments, CDATA and stray declarations.
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  html = html.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');

  // Rebuild every remaining tag from scratch: name and (for links) a safe href.
  html = html.replace(/<[^>]*>/g, normalizeTag);

  // Whatever still looks like the start of a tag is escaped as text.
  html = html.replace(new RegExp(`<(?!\\/?\\s*(?:${ALLOWED_TAG_PATTERN})(?:\\s|>|/))`, 'gi'), '&lt;');
  return html;
}

function normalizeTag(tag: string): string {
  const match = tag.match(/^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)([^>]*)>$/);
  if (!match) return '';
  const closing = match[1] === '/';
  const name = match[2].toLowerCase();
  if (!ALLOWED_TAGS.has(name)) return '';
  if (closing) return `</${name}>`;
  if (name === 'a') {
    const href = extractHref(match[3]);
    return href
      ? `<a href="${escapeAttribute(href)}" rel="noopener noreferrer" target="_blank">`
      : '<a>';
  }
  return VOID_TAGS.has(name) ? `<${name}>` : `<${name}>`;
}

function extractHref(attributes: string): string {
  const match = attributes.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const value = (match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
  return /^(https?:|mailto:|tel:)/i.test(value) ? value : '';
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Best-effort plain-text alternative for a message that only has HTML. */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(?:p|div|li|blockquote|h[1-6]|tr|section|article|header|footer)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
