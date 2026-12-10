/**
 * Rule-based English plurals for answer names (internal to the matcher).
 * Lenient on purpose: where English allows several plurals ("octopi", "octopuses"),
 * all are produced. A wrong extra plural is harmless because exact name matches
 * always win over plural matches.
 */

/** Whole-word irregulars and invariants. These replace the regular rules for that word. */
const IRREGULAR: Record<string, readonly string[]> = {
  man: ['men'],
  woman: ['women'],
  person: ['people', 'persons'],
  child: ['children'],
  mouse: ['mice'],
  louse: ['lice'],
  goose: ['geese'],
  mongoose: ['mongooses'],
  ox: ['oxen'],
  foot: ['feet'],
  tooth: ['teeth'],
  die: ['dice'],
  penny: ['pennies', 'pence'],
  cactus: ['cacti', 'cactuses'],
  fungus: ['fungi', 'funguses'],
  octopus: ['octopi', 'octopuses'],
  hippopotamus: ['hippopotami', 'hippopotamuses'],
  platypus: ['platypuses', 'platypi'],
  nucleus: ['nuclei'],
  radius: ['radii'],
  stimulus: ['stimuli'],
  alumnus: ['alumni'],
  syllabus: ['syllabi', 'syllabuses'],
  genus: ['genera'],
  corpus: ['corpora'],
  bacterium: ['bacteria'],
  aquarium: ['aquariums', 'aquaria'],
  datum: ['data'],
  criterion: ['criteria'],
  phenomenon: ['phenomena'],
  antenna: ['antennae', 'antennas'],
  larva: ['larvae'],
  alga: ['algae'],
  amoeba: ['amoebae', 'amoebas'],
  vertebra: ['vertebrae'],
  formula: ['formulae', 'formulas'],
  index: ['indices', 'indexes'],
  matrix: ['matrices', 'matrixes'],
  appendix: ['appendices', 'appendixes'],
  vertex: ['vertices', 'vertexes'],
  vortex: ['vortices', 'vortexes'],
  axis: ['axes'],
  cherub: ['cherubim', 'cherubs'],
  quiz: ['quizzes'],
  bus: ['buses', 'busses'],
  // f / fe that keep the f
  roof: ['roofs'],
  chief: ['chiefs'],
  belief: ['beliefs'],
  chef: ['chefs'],
  reef: ['reefs'],
  proof: ['proofs'],
  safe: ['safes'],
  // f / fe with both forms in use
  hoof: ['hooves', 'hoofs'],
  scarf: ['scarves', 'scarfs'],
  dwarf: ['dwarfs', 'dwarves'],
  // invariants (and their occasional regular plural)
  deer: ['deer'],
  sheep: ['sheep'],
  fish: ['fish', 'fishes'],
  moose: ['moose'],
  bison: ['bison'],
  species: ['species'],
  series: ['series'],
  aircraft: ['aircraft'],
  spacecraft: ['spacecraft'],
  hovercraft: ['hovercraft'],
  salmon: ['salmon', 'salmons'],
  trout: ['trout', 'trouts'],
  swine: ['swine'],
  shrimp: ['shrimp', 'shrimps'],
  squid: ['squid', 'squids'],
  elk: ['elk', 'elks'],
  cod: ['cod', 'cods'],
  tuna: ['tuna', 'tunas'],
  buffalo: ['buffalo', 'buffaloes', 'buffalos'],
  offspring: ['offspring'],
  // non-"man" words ending in "man"
  human: ['humans'],
  german: ['germans'],
  shaman: ['shamans'],
  caiman: ['caimans'],
  cayman: ['caymans'],
  talisman: ['talismans'],
  ottoman: ['ottomans'],
  roman: ['romans'],
  doberman: ['dobermans', 'dobermen'],
};

/**
 * Irregular endings of compound words ("dormouse" -> "dormice", "fireman" -> "firemen",
 * "goldfish" -> "goldfish"). Checked longest first; the regular plural is also produced.
 */
const SUFFIXES: readonly (readonly [string, readonly string[]])[] = [
  ['woman', ['women']],
  ['person', ['people']],
  ['child', ['children']],
  ['mouse', ['mice']],
  ['louse', ['lice']],
  ['goose', ['geese']],
  ['tooth', ['teeth']],
  ['sheep', ['sheep']],
  ['fish', ['fish']],
  ['deer', ['deer']],
  ['foot', ['feet']],
  ['craft', ['craft']],
  ['man', ['men']],
];

/** Regular English plural rules for one lowercase word. */
function regularPlurals(w: string): string[] {
  if (/(s|x|z|ch|sh)$/.test(w)) {
    const out = [w + 'es'];
    if (/[^aeiou][aeiou]z$/.test(w)) out.push(w + 'zes'); // quiz -> quizzes
    if (/sis$/.test(w)) out.push(w.slice(0, -2) + 'es'); // analysis -> analyses
    if (/[ei]x$/.test(w) && w.length > 3) out.push(w.slice(0, -2) + 'ices'); // index -> indices
    return out;
  }
  if (/[^aeiou]y$/.test(w)) return [w.slice(0, -1) + 'ies'];
  if (/ff$|ffe$/.test(w)) return [w + 's'];
  if (/ife$/.test(w)) return [w.slice(0, -2) + 'ves', w + 's']; // knife, wife, life (cafe, safe: +s)
  if (/[^f]f$/.test(w)) return [w.slice(0, -1) + 'ves', w + 's'];
  if (/[^aeiou]o$/.test(w)) return [w + 's', w + 'es'];
  return [w + 's'];
}

/** Plurals of a single lowercase word. */
export function pluralizeWord(word: string): string[] {
  const w = word.toLowerCase();
  const fixed = IRREGULAR[w];
  if (fixed) return [...fixed];
  const out = regularPlurals(w);
  for (const [suffix, plurals] of SUFFIXES) {
    if (w.length > suffix.length && w.endsWith(suffix)) {
      const stem = w.slice(0, -suffix.length);
      for (const p of plurals) out.unshift(stem + p);
      break;
    }
  }
  return [...new Set(out)];
}

/**
 * Plural phrases for a name: the last word is pluralized ("Mountain lion" -> "mountain lions").
 * Returns lowercase strings (accents folded), meant to be passed through normalize().
 * Names that end in a number or have no letters get no plurals.
 */
export function pluralForms(name: string): string[] {
  const s = name.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  const m = /([a-z]+)[^a-z0-9]*$/.exec(s);
  if (!m) return [];
  const prefix = s.slice(0, m.index);
  return pluralizeWord(m[1]!).map((p) => prefix + p);
}
