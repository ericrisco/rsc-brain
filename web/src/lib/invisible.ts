// Characters nobody sees and an agent reads all the same: zero-width ones, those that turn the direction of a text, the
// "tag" letters of Unicode (a whole sentence can be written in them), selectors with nothing to select. Where a person
// decides on a text they are written out, as [U+200B]; tag letters, as the letters they stand for.
const HIDDEN =
  /(?:(?![\t\n\r])[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Co}\u2800\u{16FE4}\u{1D159}])+|[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]{3,}/gu
const RUN = 8

// The ones a normal text needs: those that join or colour an emoji, and those that join the letters of Persian or Hindi.
function needed(run: string, before: string, after: string): boolean {
  if (/^\uFE0F?\u200D$/.test(run))
    return (
      /[\p{Extended_Pictographic}\p{Emoji_Modifier}]$/u.test(before) &&
      /^\p{Extended_Pictographic}/u.test(after)
    )
  // One that chooses how an emoji is drawn, or makes a key of a digit; after any other sign it does nothing.
  if (/^[\uFE0E\uFE0F]$/.test(run))
    return (
      /\p{Extended_Pictographic}$/u.test(before) || (/^[0-9#*]$/.test(before) && after.startsWith('\u20E3'))
    )
  if (/^[\u200C\u200D]$/.test(run)) {
    const joins =
      /[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]/u
    return joins.test(before) && joins.test(after)
  }
  return false
}

function written(run: string): string {
  const out: string[] = []
  let tags = ''
  const codes: string[] = []
  const flush = () => {
    if (codes.length)
      out.push(`[${codes.slice(0, RUN).join(' ')}${codes.length > RUN ? ` … ×${codes.length}` : ''}]`)
    codes.length = 0
    if (tags) out.push(`[U+E0000 ${tags}]`)
    tags = ''
  }
  for (const c of run) {
    const n = c.codePointAt(0) as number
    if (n >= 0xe0020 && n <= 0xe007e) {
      if (codes.length) flush()
      tags += String.fromCharCode(n - 0xe0000)
    } else {
      if (tags) flush()
      codes.push(`U+${n.toString(16).toUpperCase().padStart(4, '0')}`)
    }
  }
  flush()
  return out.join('')
}

// The text with every character nobody sees written out. One with none comes back as it is. What comes out is text like
// what went in: it is for whatever draws or reads text, never for HTML already made.
export function inSight(text: string): string {
  return text.replace(HIDDEN, (run: string, at: number) => {
    const before = [...text.slice(Math.max(0, at - 2), at)].at(-1) ?? ''
    return needed(run, before, text.slice(at + run.length, at + run.length + 2)) ? run : written(run)
  })
}

export const hasHidden = (text: string) => inSight(text) !== text
