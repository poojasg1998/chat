/** Splits user-perceived characters so multi-codepoint emojis (❤️, 👍🏽) stay whole. */
export function graphemes(text: string): string[] {
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(t: string): Iterable<{ segment: string }> } }).Segmenter;
  if (Seg) return Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(text), s => s.segment);
  return Array.from(text);
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|‍|️|\s)+$/u;

/** WhatsApp shows 1–3 emojis with no text in a large size, without a bubble. */
export function isEmojiOnly(text: string): boolean {
  const t = (text || '').trim();
  if (!t || !EMOJI_ONLY.test(t)) return false;
  return graphemes(t.replace(/\s+/g, '')).length <= 3;
}
