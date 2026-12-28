// The words of a search (spec rsc-brain-search-at-scale «Palabras de una búsqueda»): as they were written, with their
// accents, because the Catalan stemmer needs them (migration 0043 takes them off). Not the words of `entries.ts`, which
// decide what is almost the same entry and what is similar: those stay as they are.

// Words that only join others, and the ones a question starts with, in Catalan, Spanish and English, as they are written
// and as they are typed without accents. Not here, for they say something by themselves in one of the three: «mes»
// (month; «més» is), «any» (year), «mas», «son», «sea», «era», «seu».
const STOP = new Set(
  `a al algun alguna algunes alguns allò allo als amb aquest aquesta aquestes aquests això aixo cada com d de del dels des
   el ell ella elles ells els en encara ens entre és es ha han hi ho i l la les li me més mi molt n no o on pel pels per
   perquè perqué perque però pero qual quals quan quant quanta quantes quants que què qué qui quin quina quines quins s
   se sense ser seus seva seves si sí sobre som són també tambe te un una unes uns va
   ante cómo como con contra cual cuál cuales cuáles cuando cuándo cuanta cuánta cuantas cuántas cuanto cuánto cuantos
   cuántos donde dónde e él ellas ellos esta está estan están estas este estos esa ese eso esto fue hace hacia hasta hay
   las lo los más muy ni nos os otra otras otro otros para por porque pues quien quién quienes quiénes según segun sin
   sino su sus también tambien tiene tienen todo todos u unas uno unos y ya
   an and are as at be been but by can did do does for from had has have he her his how if in into is it its many much my
   not of or our she should so than that the their them then there these they this those to us was we were what when where
   which while who whom whose why will with would you your`.split(/\s+/),
)
export const plain = (w: string) => w.normalize('NFKD').replace(/\p{M}/gu, '')

// The signs a number may have inside: «18/2026», «12.3», «v0.9.0», «INV-2026-014», «2026-03-14», «1.234,56».
const SIGNS = /[-/.:,_]/
export const withSigns = (w: string): boolean => /\p{N}/u.test(w) && SIGNS.test(w)

export const MAX_WORDS = 40
// Longer than this, the pieces of a chunk are searched but not the chunk (migration 0043, brain_numbers).
const MAX_NUMBER = 40

export type Chunk = {
  words: string[] // a number with signs inside: whole first, then its parts
  next: boolean // only a space between it and the one before
}

// A text as a stored one is read (brain_same, migration 0043). Of the accents one letter has, which are put in order when it
// is normalised, only the first ones: a thousand on one letter, that nobody writes, would take a thousand times a thousand.
export const readAs = (text: string): string =>
  text
    .replace(/([\p{M}\uFF9E\uFF9F]{8})[\p{M}\uFF9E\uFF9F]+/gu, '$1')
    .replace(/([0-9])\.(?=[ºª])/g, '$1')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ŀ/gu, 'l·')
    .replace(/l·(?=l)/gu, 'l')

// Every word of a text, in order.
export function chunks(text: string): Chunk[] {
  const out: Chunk[] = []
  let end = 0
  const t = readAs(text)
  for (const m of t.matchAll(/[\p{L}\p{M}\p{N}]+(?:[-/.:,_][\p{L}\p{M}\p{N}]+)*/gu)) {
    const parts = m[0].split(SIGNS)
    out.push({
      words: withSigns(m[0]) && m[0].length <= MAX_NUMBER ? [m[0], ...parts] : parts,
      next: out.length > 0 && t.slice(end, m.index).trim() === '',
    })
    end = m.index + m[0].length
  }
  return out
}

// Every word of a text, the numbers with signs inside by their parts.
export const wordsOf = (text: string): string[] =>
  chunks(text).flatMap((c) => (withSigns(c.words[0] ?? '') ? c.words.slice(1) : c.words))

// Whether a word says something by itself.
export const kept = (w: string): boolean => /\p{N}/u.test(w) || (plain(w).length >= 3 && !STOP.has(w))

// The words to look for: what has a figure in it, however short, and words of three letters or more that say something.
// A text with nothing else is looked for as it is.
export function searchWords(text: string): string[] {
  const all = chunks(text).flatMap((c) => c.words)
  const some = all.filter(kept)
  const out = new Map<string, string>()
  for (const w of some.length > 0 ? some : all) if (!out.has(plain(w))) out.set(plain(w), w)
  return [...out.values()].slice(0, MAX_WORDS)
}

// The parts of the numbers with signs inside: they count less than the number itself.
export function partsOf(words: string[]): Set<string> {
  return new Set(words.filter(withSigns).flatMap((w) => w.split(SIGNS)))
}

// A number says little without the word next to it («article 12», «7 bis»): the pairs of neighbours with a figure in
// one of them, which count more when they are together in a page too.
export function numberPairs(text: string): string[] {
  const all = chunks(text)
  const out = new Set<string>()
  for (const [i, c] of all.entries()) {
    const last = all[i - 1]
    if (!last || !c.next) continue
    const a = (withSigns(last.words[0] ?? '') ? last.words[0] : last.words.at(-1)) ?? ''
    const b = c.words[0] ?? ''
    if (/\p{N}/u.test(a + b) && kept(a) && kept(b)) out.add(`${a} ${b}`)
  }
  return [...out].slice(0, MAX_WORDS)
}

// The words a question starts with in the three languages, when it is written without its mark. Accents tell some of them
// from the words that only join («què», «que»).
const ASKING = new Set(
  `què quin quina quins quines qui quan quant quanta quants quantes qué cuál cuáles cuándo cuánto cuánta cuántos cuántas
   quién quiénes cómo dónde what which who whose how why when where`.split(/\s+/),
)

// The words of what is asked, when more is said around it: those of the sentences with a question mark or, with none, of
// those with a word that asks. Nothing when it is not told apart.
export function askedIn(text: string): Set<string> | null {
  const all = text.split(/(?<=[.!?\n])\s+/).filter((s) => s.trim() !== '')
  // The mark ends a sentence: «foo?bar» asks nothing.
  const marked = all.filter((s) => /\?(?![\p{L}\p{N}_=&/.])/u.test(s))
  const asked = marked.length > 0 ? marked : all.filter((s) => wordsOf(s).some((w) => ASKING.has(w)))
  return asked.length === 0 || asked.length === all.length
    ? null
    : new Set(wordsOf(asked.join(' ')).map(plain))
}
