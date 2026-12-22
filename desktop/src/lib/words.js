/** Words between spaces; in Chinese each Han character counts, and each run of other letters or digits. */
export function wordCount(text, language) {
  const word = language === 'zh-Hans' ? /\p{Ideographic}|(?:(?!\p{Ideographic})[\p{L}\p{M}\p{N}])+/gu : /\S+/g;
  return text.match(word)?.length ?? 0;
}
