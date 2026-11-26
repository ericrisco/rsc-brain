// «Almost the same» (spec learning-memory B1, plan §11.2.5): the normalised key of a text, the same in code and in
// SQL (public.brain_near_normalize, migration 0036, which fills it for what existed; test/db/upgrade-t2.test.ts holds
// both to one fixed set). Case, spaces, punctuation and list signs go; numbers and versions stay whole, so «1.2.3» and
// «3,5» are not «123» and «35». It runs on the text already redacted (CA-B13).
import { createHash } from 'node:crypto'

// Simple case mapping, one code point at a time, as PostgreSQL's builtin C.UTF-8 does: no final sigma by context, and
// a capital whose lowercase is two code points (İ) keeps the first.
function lower(s: string): string {
  let out = ''
  for (const ch of s) out += [...ch.toLowerCase()][0] ?? ch
  return out
}

export function nearNormalize(text: string): string {
  return lower(text.normalize('NFKC'))
    .replace(/^[ \t]*(?:[-*•]|[0-9]+\.)[ \t]+/gm, '')
    .replace(/(?<![0-9])[.,:]|[.,:](?![0-9])|[^\p{L}\p{N}\s.,:]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export const nearHash = (title: string, content: string): string =>
  createHash('sha256')
    .update(nearNormalize(`${title}\n${content}`))
    .digest('hex')

// The threshold of closeness in meaning for «almost the same» (spec B1), chosen once on the tuning set apart from the
// 100 pairs of gate B, with nomic-embed-text (test/fixtures/near-duplicates/README.md). Fixed before measuring (P7).
export const NEAR_SIMILARITY = 0.87

// Words that turn a sentence around, in English and Spanish; «n't» leaves a «t» once normalised.
const NEGATIONS = new Set(
  'not no never none nor cannot without t dont doesnt isnt arent wasnt werent wont cant nunca jamás jamas ni sin ningún ningun ninguna ninguno tampoco nada nadie'.split(
    ' ',
  ),
)
export const NEGATION = '¬'

// The decisive fingerprint of a text (spec B1, CA-B15): its numbers and versions as written, and one mark per negation,
// sorted. Two texts close in meaning are the same only when their fingerprints are equal: a number, a version or a «not»
// of difference keeps them apart with any model.
export function decisive(text: string): string[] {
  const out: string[] = []
  for (const w of nearNormalize(text).split(' ')) {
    if (!w) continue
    if (/[0-9]/.test(w)) out.push(w)
    else if (NEGATIONS.has(w)) out.push(NEGATION)
  }
  return out.sort()
}
