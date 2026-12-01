// Multi-part longforms (1, 2 or 3 parts) — mirror of voicecast src/lib/parts.js.
// Change one, change both. Part breaks are a "[PART 2]" / "[PART 3]" line in
// the longform body; part 1 has no marker. Each part is cast or recorded on
// its own and fills one episode slot: part 1 -> body, 2 -> body2, 3 -> body3.

export const PART_SLOTS = ['body', 'body2', 'body3'];

const MARKER_LINE = /^[ \t]*\[PART[ \t]+(\d)\][ \t]*$/gim;

export function splitParts(body) {
  const text = String(body || '');
  const parts = text.split(MARKER_LINE).filter((_, i) => i % 2 === 0).map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts : [text.trim()];
}

// Episode slot for a cast/take of part n (1-3); anything else -> 'body'.
export function slotForPart(n) {
  return PART_SLOTS[(Number(n) || 1) - 1] || 'body';
}
