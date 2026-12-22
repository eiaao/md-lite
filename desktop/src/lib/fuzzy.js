// Typed letters against names, in order, preferring starts of words and runs of letters (macOS FuzzyMatch).

/** A score, or null when not every letter of `query` appears in `name` in order. */
export function fuzzyScore(query, name) {
  const needle = [...query.toLowerCase()].filter((c) => c.trim());
  const hay = [...name.toLowerCase()];
  let score = 0;
  let index = 0;
  let previous = -2;
  for (let at = 0; at < hay.length && index < needle.length; at++) {
    if (hay[at] !== needle[index]) continue;
    const wordStart = at === 0 || ' -_./\\'.includes(hay[at - 1]);
    score += 1 + (at === previous + 1 ? 5 : 0) + (wordStart ? 3 : 0);
    previous = at;
    index++;
  }
  return index === needle.length ? score - Math.floor(hay.length / 8) : null;
}

/** The items that match, best first; a match in the name counts more than one in the place. */
export function rank(query, items, name, place) {
  if (!query.trim()) return items;
  return items.map((item) => {
    const own = fuzzyScore(query, name(item));
    const around = fuzzyScore(query, place(item));
    return { item, score: Math.max(own === null ? -Infinity : own + 20, around ?? -Infinity) };
  }).filter(({ score }) => score > -Infinity).sort((a, b) => b.score - a.score).map(({ item }) => item);
}
