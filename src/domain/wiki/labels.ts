// The lines of the log and the activity that name who did it: «Approved by Ana with the key "ci": Prices». Names are
// what a person typed, colons and quotes included, and the web reads the title back out of the line (web/src/lib/
// activity.ts). So the key always goes in quotes, as JSON, and the owner too when the bare name could be mistaken; and
// both are cut to fit, so what follows is still there in the 200 characters the activity keeps.
const MAX = 60

// As JSON, at most MAX characters with its quotes and escapes. Cut by whole characters, with «…».
function quoted(name: string): string {
  const all = JSON.stringify(name)
  if (all.length <= MAX) return all
  const letters = [...name]
  let n = 0
  let size = 3 // the quotes and the «…»
  for (const x of letters) {
    size += JSON.stringify(x).length - 2
    if (size > MAX) break
    n += 1
  }
  return JSON.stringify(`${letters.slice(0, n).join('')}…`)
}

// A name in a sentence of a message that agents read and follow: always in quotes, and in one line. Whatever would break it,
// or hide or turn round what comes after, is a space.
export const nameInMessage = (name: string): string =>
  quoted(
    name
      .replace(/[\p{Cc}\p{Zl}\p{Zp}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )

const who = (owner: string) =>
  owner.length <= MAX && !/[":\n]| with the key /.test(owner) ? owner : quoted(owner)

export type ByKey = { owner: string; key: string }

export const byKeyLabel = (verb: 'Approved' | 'Partly approved', by: ByKey, title: string) =>
  `${verb} by ${who(by.owner)} with the key ${quoted(by.key)}: ${title}`
export const writtenLabel = (key: string, title: string) => `Written directly by ${quoted(key)}: ${title}`
