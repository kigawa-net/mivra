/** Escape text and turn it into simple paragraphs/line breaks for the editor. */
export function textToHtml(text: string): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/**
 * Newsletters ship fixed widths (`<table width="600">`, `<img width="600">`, and
 * inline `style="width:600px"`). Inside a phone-sized iframe that means scrolling
 * sideways through the mail, so under the frame's own 760px the widths are pulled
 * back to the frame. Desktop rendering is untouched: the media query keys off the
 * iframe viewport, not the page. `!important` is what beats the inline styles
 * templates ship with.
 */
const MOBILE_FRAME_CSS = `@media (max-width: 760px) {
  html { -webkit-text-size-adjust: 100%; }
  body { overflow-wrap: anywhere; }
  img { max-width: 100% !important; height: auto !important; }
  /* A table's own width and its cells' fixed widths both feed the min-content
     floor, so clamping alone is not enough — the table keeps overflowing by the
     sum of its columns. Drop the specified widths and let auto layout fit. */
  table { width: auto !important; max-width: 100% !important; }
  table td, table th { width: auto !important; max-width: 100% !important; }
  pre { white-space: pre-wrap; word-break: break-word; }
}`;

/**
 * Wrap untrusted mail HTML in the sandboxed iframe document: no scripts, no
 * same-origin, no remote resources unless the reader opted into images, links
 * escaping to a new tab, and the phone-width rules above.
 */
export function sandboxedHtml(html: string, allowImages: boolean): string {
  const images = allowImages ? 'https: data:' : 'data:';
  const policy = `default-src 'none'; style-src 'unsafe-inline'; img-src ${images}; font-src data:`;
  return `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${policy}">`
    + `<style>${MOBILE_FRAME_CSS}</style></head><body>${html}</body></html>`;
}
