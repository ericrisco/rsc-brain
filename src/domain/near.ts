// «Almost the same» (spec learning-memory B1, plan §11.2.5): the normalised key of a text. One definition, here, for
// every script (letters and marks of any alphabet, digits of any system); what existed is filled by the step in code
// 0037_near_hash (review round 1, E3). Case, spaces, punctuation and list signs go; numbers and versions stay whole, so
// «1.2.3» and «3,5» are not «123» and «35». It runs on the text already redacted (CA-B13).
import { createHash } from 'node:crypto'

export function nearNormalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^[ \t]*(?:[-*•]|\p{Nd}+\.)[ \t]+/gmu, '')
    .replace(/(?<!\p{Nd})[.,:]|[.,:](?!\p{Nd})|[^\p{L}\p{M}\p{N}\s.,:]/gu, ' ')
    .replace(/\s+/gu, ' ')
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
    if (/\p{Nd}/u.test(w)) out.push(w)
    else if (NEGATIONS.has(w)) out.push(NEGATION)
  }
  return out.sort()
}
