// «Almost the same» (spec learning-memory B1, plan §11.2.5): the normalised key of a text. One definition, here, for
// every script; what existed is filled by the step in code 0042_near_hash (review round 1, E3). It passes over what
// cannot change what a text says, and nothing else: case, repeated spaces, the marks of a list or of emphasis, and the full
// stop that ends a line. Any other sign counts, commas, quotes and dashes too: «No, use it» is not «No use it», nor «-5»
// «+5». Merging loses the second text and keeping a duplicate loses nothing, so in doubt they stay apart (a dash before a
// number may be a minus, and «#» a comment). It runs on the text already redacted (CA-B13).
import { createHash } from 'node:crypto'

export function nearNormalize(text: string): string {
  // A number is of a list when it counts, 1, 2, 3… (or 1 every time, as Markdown lets): «2026.» is what the text says.
  let last = 0
  const counts = (mark: string, n: string) => {
    if (n !== '1' && Number(n) !== last + 1) return mark
    last = Number(n)
    return ''
  }
  return text
    .normalize('NFC')
    .toLowerCase()
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/(?<!\S)(\*{1,3})(\p{L}(?:[^*]*[\p{L}\p{M}\p{N}])?)\1(?![^\s.,;:!?])/gu, '$2')
        .replace(/^[-*•]\s+(?=\p{L})/u, '')
        .replace(/^(\d{1,3})\.\s+(?=\p{L})/u, counts)
        .replace(/(?<=[^\s./\\*])\.$/, '')
        .replace(/\s+/g, ' '),
    )
    .filter(Boolean)
    .join('\n')
}

export const nearHash = (title: string, content: string): string =>
  createHash('sha256')
    .update(nearNormalize(`${title}\n${content}`))
    .digest('hex')

// How close in meaning an entry is to be named to whoever saves a text («it looks like this one»). It never merges them:
// the opposite of a text is as close to it as a paraphrase. Chosen once on the tuning set, apart from the 100 pairs of
// gate B, with nomic-embed-text (test/fixtures/near-duplicates/README.md). Fixed before measuring (P7).
export const NEAR_SIMILARITY = 0.87
