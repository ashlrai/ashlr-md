/**
 * headings.ts: the heading rule the spec, review and runbook parsers share.
 * Each used to carry its own copy of both.
 */

/** An ATX heading line: its `#` marks (1 to 6) and its text. */
export const HEADING_RE = /^(#{1,6})\s+(.+)/;

/** A heading's text as section titles are compared: lower case, single spaces. */
export function normaliseTitle(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}
