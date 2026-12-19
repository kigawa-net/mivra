import { Fragment } from 'react';
import { highlightPartsMany, searchNeedles } from '../format';

/** Renders text with the search terms wrapped in <mark>. */
export function Highlight({ text, query }: { text: string; query?: string }) {
  if (!query?.trim()) return <>{text}</>;
  const needles = searchNeedles(query);
  if (needles.length === 0) return <>{text}</>;
  return <>{highlightPartsMany(text, needles).map((part, index) => part.match
    ? <mark key={index}>{part.text}</mark>
    : <Fragment key={index}>{part.text}</Fragment>)}</>;
}
