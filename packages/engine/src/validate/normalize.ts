/** Combining marks left behind by NFKD decomposition (accents, umlauts, cedillas, ...). */
const MARKS = /\p{M}+/gu;

/** Latin letters that NFKD does not decompose, folded to their usual ASCII spelling. */
const FOLD: Record<string, string> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  ł: 'l',
  đ: 'd',
  ð: 'd',
  þ: 'th',
  ı: 'i',
};
const FOLD_RE = /[ßæœøłđðþı]/g;

/** NFKD + lowercase + strip combining marks. Lowercasing can itself produce marks ("İ"), so marks go last. */
function stripMarks(input: string): string {
  return input.normalize('NFKD').toLowerCase().replace(MARKS, '');
}

/**
 * Lowercase, accents stripped, and non-decomposing Latin letters folded ("Strauß" -> "strauss").
 * Spaces and punctuation are kept. Shared by normalize() and the plural rules.
 */
export function foldLatin(input: string): string {
  return stripMarks(input).replace(FOLD_RE, (ch) => FOLD[ch] ?? '');
}

/** Leading spaces/punctuation never matter; then drop an article "the" followed by whitespace. */
function dropLeadingArticle(s: string): string {
  return s.replace(/^[^\p{L}\p{N}]+/u, '').replace(/^the\s+/, '');
}

/**
 * Matching key: NFKD, strip accents/diacritics, lowercase, drop a leading "the ",
 * remove every character that is not a-z or 0-9.
 * normalize("  The Café-Racer! ") === "caferacer"
 */
export function normalize(input: string): string {
  return dropLeadingArticle(foldLatin(input)).replace(/[^a-z0-9]/g, '');
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/gu;

/**
 * Letters and digits in the form, ignoring spaces, punctuation and a leading "the "
 * exactly like normalize() (accents folded). letterCount("T. rex") === 4,
 * letterCount("The Lion King") === letterCount("Lion King") === 8.
 */
export function letterCount(form: string): number {
  const m = dropLeadingArticle(stripMarks(form)).match(LETTER_OR_DIGIT);
  return m ? m.length : 0;
}

// Reused DP rows for boundedEditDistance (engine code is single-threaded).
let rowA: Int32Array = new Int32Array(64);
let rowB: Int32Array = new Int32Array(64);
let rowC: Int32Array = new Int32Array(64);

/**
 * Damerau-Levenshtein (optimal string alignment) distance, but gives up early:
 * returns any value > max as soon as the distance is known to exceed max.
 */
export function boundedEditDistance(a: string, b: string, max: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;
  if (rowA.length <= lb) {
    const size = (lb + 1) * 2;
    rowA = new Int32Array(size);
    rowB = new Int32Array(size);
    rowC = new Int32Array(size);
  }
  // pp = row i-2, prev = row i-1, cur = row i
  let pp = rowA;
  let prev = rowB;
  let cur = rowC;
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    const ca = a.charCodeAt(i - 1);
    const caPrev = i > 1 ? a.charCodeAt(i - 2) : -1;
    cur[0] = i;
    let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cb = b.charCodeAt(j - 1);
      const cost = ca === cb ? 0 : 1;
      let v = prev[j - 1]! + cost;
      const del = prev[j]! + 1;
      if (del < v) v = del;
      const ins = cur[j - 1]! + 1;
      if (ins < v) v = ins;
      if (i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && caPrev === cb) {
        const tr = pp[j - 2]! + 1;
        if (tr < v) v = tr;
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    // Safe for OSA too: a transposition in row i+1 costs at least (min of row i).
    if (rowMin > max) return max + 1;
    const t = pp;
    pp = prev;
    prev = cur;
    cur = t;
  }
  return prev[lb]!;
}

/** Damerau-Levenshtein (optimal string alignment) distance. */
export function editDistance(a: string, b: string): number {
  return boundedEditDistance(a, b, a.length + b.length);
}
