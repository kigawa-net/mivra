import { Fragment } from 'react';
import { highlightParts } from '../format';

/** Renders text with query matches wrapped in <mark>. */
export function Highlight({ text, query }: { text: string; query?: string }) {
  if (!query?.trim()) return <>{text}</>;
  return <>{highlightParts(text, query).map((part, index) => part.match
    ? <mark key={index}>{part.text}</mark>
    : <Fragment key={index}>{part.text}</Fragment>)}</>;
}
