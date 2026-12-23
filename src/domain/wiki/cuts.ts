// What a purge has to find besides the text that must go: the copies of it that were cut (a label of the activity, a
// line of the log, the name a proposal was given). They end where it goes on, so the whole text is not in them.
//
// A copy is cut where it says «…», or at its end when it fills what its column holds. What is before the cut goes when it
// is a start of the purged text, and enough of one: two words that say something, the second from its first letter
// («Maria Q…»). One word alone («Maria…», «Installation…») is anybody's, and stays. So the words may be both of the text, or
// the first may be the one before it where it stood whole: that tells the start of a single name («… of Maria Qu…», for
// «Quintana»), and of the second piece of a text purged in two. When the text is one word, the start of it goes by itself
// from its eighth letter, or its fifth sign when it has a figure (an id): a shorter one may be another word.
import { kept } from '../search-words.ts'

const BROKEN = 8
const BROKEN_FIGURE = 5
const LEAD_ROOM = 80
const CUT = /…|\.{3,}/gu
const WORD = /[\p{L}\p{M}\p{N}]/u

// One letter as it is compared: decomposed (a cut may leave its accent out) and in one case, as the scrub matches them.
const folded = new Map<string, string[]>()
function fold(char: string): string[] {
  const known = folded.get(char)
  if (known) return known
  const out = [...char.normalize('NFD')].map((c) => {
    if (c === 'ı') return c
    const up = c.toUpperCase()
    const low = ([...up].length === 1 ? up : c).toLowerCase()
    return [...low].length === 1 ? low : c
  })
  if (folded.size < 5000) folded.set(char, out)
  return out
}

type Units = { is: string[]; at: number[] } // each letter, and where it is in the text
function unitsOf(text: string): Units {
  const is: string[] = []
  const at: number[] = []
  let i = 0
  for (const char of text) {
    for (const u of fold(char)) {
      is.push(u)
      at.push(i)
    }
    i += char.length
  }
  return { is, at }
}

const says = (word: string[]) => kept(word.join('').normalize('NFC'))

type Needle = {
  is: string[]
  back: number[] // the longest start of it that is also the end of its first i letters
  second: number // letters up to the first of its second word that says something
  first: [from: number, to: number] // its first word that says something
}

function needleOf(text: string): Needle {
  const { is } = unitsOf(text.normalize('NFC'))
  const back = [0, 0]
  for (let i = 1, k = 0; i < is.length; i++) {
    while (k > 0 && is[i] !== is[k]) k = back[k] as number
    if (is[i] === is[k]) k += 1
    back.push(k)
  }
  const words: [number, number][] = []
  for (let i = 0; i < is.length; ) {
    let to = i
    while (to < is.length && WORD.test(is[to] as string)) to += 1
    if (to > i && says(is.slice(i, to))) words.push([i, to])
    i = Math.max(to, i + 1)
  }
  return {
    is,
    back,
    second: words[1] ? words[1][0] + 1 : Number.POSITIVE_INFINITY,
    first: words[0] ?? [0, is.length],
  }
}

export type Span = { from: number; to: number; needle: number; letters: number }
type Whole = { from: number; to: number }

export class Cuts {
  private readonly needles: Needle[]
  private readonly leads: Set<string>[]
  constructor(texts: string[]) {
    this.needles = texts.map(needleOf)
    this.leads = texts.map(() => new Set())
  }

  // The word before `end` that says something, and all from it to there; null when there is none near.
  private lead(is: string[], end: number, whole: boolean): string | null {
    const least = Math.max(0, end - LEAD_ROOM)
    for (let to = end; to > least; ) {
      if (!WORD.test(is[to - 1] as string)) {
        to -= 1
        continue
      }
      let from = to
      while (from > least && WORD.test(is[from - 1] as string)) from -= 1
      if (from === least && !(whole && least === 0)) return null
      if (says(is.slice(from, to))) return is.slice(from, end).join('')
      to = from
    }
    return null
  }

  // A purged text stands whole here, from `at`: what is before it.
  learn(text: string, at: number, needle: number): void {
    const from = Math.max(0, at - LEAD_ROOM * 2)
    const { is } = unitsOf(text.slice(from, at))
    const lead = this.lead(is, is.length, from === 0)
    if (lead) this.leads[needle]?.add(lead)
  }

  // Where a text is cut: what is before the cut ends at `end`, and the cut itself at `to`.
  private static points(text: string, full: boolean): { end: number; to: number }[] {
    const out = [...text.matchAll(CUT)].map((m) => ({ end: m.index, to: m.index + m[0].length }))
    if (full && out.at(-1)?.to !== text.length) out.push({ end: text.length, to: text.length })
    // A cut may break a letter in two, or leave a space.
    for (const p of out) while (p.end > 0 && /[\s\ufffd]/u.test(text[p.end - 1] as string)) p.end -= 1
    return out
  }

  // The starts of the purged texts that a cut left in this one, outside where they are whole.
  find(text: string, full: boolean, whole: Whole[]): Span[] {
    const points = Cuts.points(text, full)
    if (points.length === 0) return []
    const { is, at } = unitsOf(text)
    const best = new Map<number, Span>()
    for (const [n, needle] of this.needles.entries()) {
      let k = 0
      let p = 0
      let w = 0
      for (let i = 0; i <= is.length && p < points.length; i++) {
        const here = i < is.length ? (at[i] as number) : text.length
        while (p < points.length && (points[p]?.end as number) <= here) {
          const point = points[p] as { end: number; to: number }
          while (w < whole.length && (whole[w] as Whole).from < point.end) w += 1
          const clear = whole[w - 1]?.to ?? 0
          for (let left = k; left > 0; left = needle.back[left] as number) {
            const from = at[i - left] as number
            if (from < clear || (from === at[i - left - 1] && i - left > 0)) continue
            if (!this.counts(n, is, i - left, left)) continue
            const was = best.get(p)
            if (!was || from < was.from) best.set(p, { from, to: point.to, needle: n, letters: left })
            break
          }
          p += 1
        }
        if (i === is.length) break
        while (k > 0 && (k === needle.is.length || is[i] !== needle.is[k])) k = needle.back[k] as number
        if (is[i] === needle.is[k]) k += 1
      }
    }
    return [...best.values()].sort((a, b) => a.from - b.from)
  }

  private counts(n: number, is: string[], from: number, letters: number): boolean {
    const { first, second, is: all } = this.needles[n] as Needle
    if (letters > first[0]) {
      const lead = this.lead(is, from, true)
      if (lead && this.leads[n]?.has(lead)) return true
    }
    if (from > 0 && WORD.test(is[from - 1] as string)) return false
    if (letters >= second) return true
    if (second !== Number.POSITIVE_INFINITY) return false
    const broken = letters - first[0]
    return (
      letters < first[1] &&
      (broken >= BROKEN ||
        (broken >= BROKEN_FIGURE && all.slice(first[0], letters).some((c) => /\p{N}/u.test(c))))
    )
  }

  // How much of the start of each text these words say before they go on in another way, or end: what somebody else wrote
  // that begins the same. A start that ends in a cut is a copy like any other, and says nothing of whose it is.
  // `full`: a text of that length was cut there.
  own(texts: string[], full: number[]): number[] {
    const most = this.needles.map(() => 0)
    for (const raw of new Set(texts)) {
      const text = raw.normalize('NFC')
      const ends = new Set(Cuts.points(text, full.includes(raw.length)).map((p) => p.end))
      const { is, at } = unitsOf(text)
      for (const [n, needle] of this.needles.entries()) {
        let k = 0
        for (let i = 0; i <= is.length; i++) {
          const goesOn = i < is.length && is[i] === needle.is[k]
          if (!goesOn && k > (most[n] as number) && !ends.has(at[i] ?? text.length)) most[n] = k
          if (i === is.length) break
          while (k > 0 && (k === needle.is.length || is[i] !== needle.is[k])) k = needle.back[k] as number
          if (is[i] === needle.is[k]) k += 1
        }
      }
    }
    return most
  }
}
