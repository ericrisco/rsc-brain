// The refusals of the server that the web shows about an email, a name, an invitation accepted with an account and a new
// password by link have their Spanish: the message and the way out of each are read from the source and looked for in the
// translations, or they would come out in English. Not every refusal of the server: most are for programs, and the web asks
// before sending what those refuse.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, it } from 'node:test'
import { setLocale } from '../../web/src/locale.ts'
import { localizeMessage } from '../../web/src/text.ts'

// The errors (src/core/errors.ts), with their texts: 'one' or `with ${something}`, side by side.
const MADE = /\b(?:conflict|invalid|denied|unauthorized|new AppError)\(/g
const TEXT = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/y

// The texts of a call from its «(»: what is between quotes, up to the «)» that closes it.
function textsAt(src: string, from: number): string[] {
  const out: string[] = []
  let depth = 1
  for (let i = from; i < src.length && depth > 0; i++) {
    TEXT.lastIndex = i
    const m = TEXT.exec(src)
    if (m) {
      out.push((m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(['"`\\])/g, '$1'))
      i = TEXT.lastIndex - 1
    } else if (src[i] === '(') depth += 1
    else if (src[i] === ')') depth -= 1
  }
  // A sentence, not a code nor a piece of one.
  return out.filter((t) => /^["A-Z$].* .*[.!?)]$/s.test(t) && !/SELECT|UPDATE /.test(t))
}
type Refusal = { code: string; texts: string[] }
const refusals = (file: string): Refusal[] => {
  const src = readFileSync(new URL(`../../src/domain/${file}`, import.meta.url), 'utf8')
  return [...src.matchAll(MADE)].map((m) => {
    const from = (m.index ?? 0) + m[0].length
    return {
      code: /^\s*(?:\d+,\s*)?'([a-z_]+)'/.exec(src.slice(from))?.[1] ?? m[0],
      texts: textsAt(src, from),
    }
  })
}
// With something in the place of what changes: a number, or an email, as its Spanish has it.
const inEnglish = (t: string) =>
  ['5', 'ana@example.com'].every((x) => {
    const said = t.replace(/\$\{[^}]*\}/g, x)
    return localizeMessage(said) === said
  })

const CODES = [
  'email_changed',
  'email_confirmed',
  'email_taken_off',
  'invitation_for_another',
  'invitation_own',
  'too_many_changes',
]
// Of these files, all of them; of the others, those of the codes.
const WHOLE = ['login.ts', 'accounts.ts']

before(() => setLocale('es'))
after(() => setLocale('en'))

it('each has its Spanish', () => {
  const all = [...WHOLE, 'admin.ts', 'invitations.ts'].flatMap((file) =>
    refusals(file)
      .filter((r) => WHOLE.includes(file) || CODES.includes(r.code))
      .map((r) => ({ ...r, file })),
  )
  for (const code of CODES)
    assert.ok(
      all.some((r) => r.code === code && r.texts.length === 2),
      `${code} is found`,
    )
  assert.ok(all.flatMap((r) => r.texts).length > 60)
  assert.deepEqual(
    all.flatMap((r) => r.texts.filter((t) => inEnglish(t)).map((t) => `${r.file}: ${t}`)),
    [],
  )
})
it('and this would see one without', () => {
  assert.equal(inEnglish('Nobody has written this one in Spanish.'), true)
  assert.equal(inEnglish('That is already the email you sign in with.'), false)
})
