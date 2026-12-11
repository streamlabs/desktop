const URL_PATTERN = /https?:\/\/\S+/g;

function codePointWeight(cp: number, lightRanges: number[][]) {
  return lightRanges.some(([start, end]) => cp >= start && cp <= end) ? 1 : 2;
}

/**
 * Whether the text fits maxLength when code points inside lightRanges count 1, every other code
 * point (CJK, emoji, ...) counts 2, and every link counts 23.
 * X counts a whole emoji sequence (a flag, a family) as one 2, but each code point here counts 2,
 * so such emoji are overcounted and a post X would accept can be rejected.
 */
export function validateCodePointWeight(text: string, maxLength: number, lightRanges: number[][]) {
  const links = text.match(URL_PATTERN) ?? [];
  let length = links.length * 23;
  for (const char of text.replace(URL_PATTERN, '')) {
    length += codePointWeight(char.codePointAt(0)!, lightRanges);
  }
  return length <= maxLength;
}
