/**
 * Search query parsing shared by the API and the SPA.
 *
 * Free text matches the subject and any address (From/To/Cc/Bcc). A term can be
 * narrowed with `from:`, `to:`, `cc:`, or `subject:`, e.g.
 * `from:example.com subject:請求 四半期`. Double quotes keep spaces inside one
 * term. Unknown `field:value` prefixes are treated as free text.
 */

export type SearchField = 'any' | 'from' | 'to' | 'cc' | 'subject';

export interface SearchTerm {
  field: SearchField;
  value: string;
}

const FIELDS = new Set<SearchField>(['from', 'to', 'cc', 'subject']);
/** Bounds keep a pathological query from building a huge SQL statement. */
export const MAX_SEARCH_TERMS = 8;
export const MAX_SEARCH_TERM_LENGTH = 100;

/** Split on whitespace, keeping double-quoted spans together. */
export function tokenizeSearch(input: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && /\s/.test(char)) {
      if (current) tokens.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

/** Parse a raw `q` value into at most `MAX_SEARCH_TERMS` terms. */
export function parseSearchQuery(input: string): SearchTerm[] {
  const terms: SearchTerm[] = [];
  for (const token of tokenizeSearch(input.slice(0, MAX_SEARCH_TERM_LENGTH * MAX_SEARCH_TERMS))) {
    const match = /^([a-zA-Z]+):(.*)$/.exec(token);
    const field = match ? (match[1].toLowerCase() as SearchField) : null;
    const rawValue = match && field && FIELDS.has(field) ? match[2] : token;
    const value = rawValue.trim().slice(0, MAX_SEARCH_TERM_LENGTH);
    if (!value) continue;
    terms.push({ field: field && FIELDS.has(field) ? field : 'any', value });
    if (terms.length >= MAX_SEARCH_TERMS) break;
  }
  return terms;
}

/** Human-readable form for headings and highlights. */
export function formatSearchTerms(terms: SearchTerm[]): string {
  return terms.map((term) => (term.field === 'any' ? term.value : `${term.field}:${term.value}`)).join(' ');
}
