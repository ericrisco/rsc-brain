// No English left in the Spanish web (e2e Alex F19): every text of T, called with a few sets of arguments,
// reads differently in Spanish than in English, except product names, addresses, commands and words that are
// the same in both languages. The connection kit the server sends and the journal byline are checked too.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { connectKit } from '../../src/mcp/kit.ts'
import { byline } from '../../web/src/lib/journal.ts'
import { setLocale } from '../../web/src/locale.ts'
import { localizeMessage, T } from '../../web/src/text.ts'

afterEach(() => setLocale('en'))

// Texts that are rightly the same in Spanish: names, an address, a command, a symbol, and words Spanish shares.
const SAME_IN_BOTH = new Set([
  'product',
  'brandFallback',
  'shell.wiki',
  'wiki.map',
  'kind.error',
  'home.readmeUrl',
  'profile.tokens',
  'overview.step1ReconnectCommand',
  'admin.factory',
  'graph.inspector',
  'graph.arrow',
  'activity.installation',
  // Called here with a number; the web only ever passes status, addresses or links out, all translated.
  'review.otherChanged',
  // «Roles» is the same word in Spanish.
  'words.items.7.term',
])

const ARGSETS: unknown[][] = [
  [],
  [1],
  [2],
  ['Ana'],
  [2, 3],
  ['Ana', 'Bo'],
  [1, 'Ana'],
  ['Ana', 2],
  [3, 3, 3],
  ['Ana', 'Bo', 'Cy'],
]

type Getter = () => unknown

function call(get: Getter, args: unknown[]): unknown {
  try {
    return (get() as (...a: unknown[]) => unknown)(...args)
  } catch {
    return undefined
  }
}

// The words a text has once the arguments are taken out: a text made only of arguments says nothing to translate.
function words(text: string, args: unknown[]): string {
  if (/(undefined|NaN|\[object)/.test(text)) return ''
  let rest = text
  for (const a of args) rest = rest.split(String(a)).join(' ')
  return rest.replace(/[^A-Za-z]+/g, ' ').trim()
}

function leaks(): string[] {
  const found = new Map<string, string>()
  const note = (path: string, text: string) => {
    if (!SAME_IN_BOTH.has(path) && !found.has(path)) found.set(path, text)
  }
  const at = (locale: 'en' | 'es', get: Getter) => {
    setLocale(locale)
    return get()
  }
  const walk = (path: string[], get: Getter) => {
    const key = path.join('.')
    const en = at('en', get)
    if (typeof en === 'string') {
      if (at('es', get) === en && /[a-z]{3}/i.test(words(en, []))) note(key, en)
      return
    }
    if (typeof en === 'function') {
      for (const args of ARGSETS) {
        setLocale('en')
        const e = call(get, args)
        setLocale('es')
        const s = call(get, args)
        if (typeof e === 'string' && e === s && /[a-z]{3}/i.test(words(e, args))) note(key, e)
        if (Array.isArray(e) && Array.isArray(s))
          e.forEach((part, i) => {
            if (typeof part === 'string' && part === s[i] && /[a-z]{3}/i.test(words(part, args)))
              note(`${key}[${i}]`, part)
          })
      }
      return
    }
    if (en && typeof en === 'object')
      for (const k of Object.keys(en as object))
        walk([...path, k], () => (get() as Record<string, unknown>)[k])
  }
  walk([], () => T)
  return [...found].map(([path, text]) => `${path}: ${text}`)
}

test('no text of the web stays in English when the web is in Spanish', () => {
  assert.deepEqual(leaks(), [])
})

test('the connection kit the server sends reads in Spanish: every note and every title', () => {
  const kit = connectKit({ mcpUrl: 'https://brain.example.com/mcp', brain: 'growth' })
  const texts = new Set<string>()
  const walk = (v: unknown, key = '') => {
    if (typeof v === 'string' && (key === 'note' || key === 'title')) texts.add(v)
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k)
  }
  walk(kit)
  assert.ok(texts.size > 10)
  setLocale('es')
  const english = [...texts].filter((t) => localizeMessage(t) === t)
  assert.deepEqual(english, [])
})

test('who wrote an entry reads in Spanish', () => {
  setLocale('es')
  const eric = { id: 'u1', name: 'Eric' }
  assert.equal(
    byline({ author: eric, onBehalf: null, client: 'claude-code', ref: null }),
    'Claude Code de Eric',
  )
  assert.equal(byline({ author: eric, onBehalf: null, client: 'web', ref: null }), 'Eric, en la web')
  assert.equal(
    byline({ author: { id: 'f', name: 'RSC Factory' }, onBehalf: eric, client: null, ref: 'run r_x' }),
    'RSC Factory (run r_x) en nombre de Eric',
  )
})

test('a status change that was not saved says so in Spanish, with no English word inside', () => {
  setLocale('es')
  assert.equal(
    T.wiki.notSaved('status', 'Not allowed.', 4, false),
    'No se ha guardado el cambio de estado: Not allowed. Tus otros cambios están guardados como revisión 4.',
  )
  assert.match(T.wiki.notSaved('move', 'x', 4, true), /^No se ha guardado el traslado: x\. Tampoco/)
})
