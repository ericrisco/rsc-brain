// Characters nobody sees, for what a person writes about themselves and others read to know who they are: the name, the
// email, and in what an agent is told of them. The same as web/src/lib/invisible.ts, which writes them out where a person decides on a text: zero-width ones,
// those that turn the direction, the tag letters, the fillers that count as letters or signs and draw nothing.
const HIDDEN =
  /(?:(?![\t\n\r])[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Co}\u2800\u{16FE4}\u{1D159}])+|[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]{3,}/gu
const JOINED =
  /[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]/u

// The ones a normal text needs: those that join or colour an emoji, and those that join the letters of Persian or Hindi.
function needed(run: string, before: string, after: string): boolean {
  if (/^\uFE0F?\u200D$/.test(run))
    return (
      /[\p{Extended_Pictographic}\p{Emoji_Modifier}]$/u.test(before) &&
      /^\p{Extended_Pictographic}/u.test(after)
    )
  if (/^[\uFE0E\uFE0F]$/.test(run))
    return (
      /\p{Extended_Pictographic}$/u.test(before) || (/^[0-9#*]$/.test(before) && after.startsWith('\u20E3'))
    )
  return /^[\u200C\u200D]$/.test(run) && JOINED.test(before) && JOINED.test(after)
}

export function hasHidden(text: string): boolean {
  for (const m of text.matchAll(HIDDEN)) {
    const before = [...text.slice(Math.max(0, m.index - 2), m.index)].at(-1) ?? ''
    const end = m.index + m[0].length
    if (!needed(m[0], before, text.slice(end, end + 2))) return true
  }
  return false
}

// The same text with a space where there was something nobody sees.
export const shown = (text: string): string =>
  text.replace(HIDDEN, (run: string, at: number) => {
    const before = [...text.slice(Math.max(0, at - 2), at)].at(-1) ?? ''
    const end = at + run.length
    return needed(run, before, text.slice(end, end + 2)) ? run : ' '
  })

// A name others read: 1 to 80 characters in one line, all of them to be seen, and one at least that is a letter, a number or
// a sign. Null: it is not one.
export function nameOf(v: unknown): string | null {
  const n = typeof v === 'string' ? v.trim() : ''
  return n &&
    n.length <= 80 &&
    !/[\p{Cc}\p{Cs}]/u.test(n) &&
    !hasHidden(n) &&
    /[\p{L}\p{N}\p{P}\p{S}]/u.test(n)
    ? n
    : null
}
