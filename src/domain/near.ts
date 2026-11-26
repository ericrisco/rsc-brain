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
