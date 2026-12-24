// No English left in the Spanish web (e2e Alex F19): every text of T, called with a few sets of arguments,
// reads differently in Spanish than in English, except product names, addresses, commands and words that are
// the same in both languages. The connection kit the server sends and the journal byline are checked too.
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { NAME_NOTE } from '../../src/domain/connections.ts'
import { REVIEW_LATER_IS_FOR_CURATORS } from '../../src/domain/wiki/changes.ts'
import { connectKit } from '../../src/mcp/kit.ts'
import { auditDetail } from '../../web/src/lib/admin.ts'
import { byline } from '../../web/src/lib/journal.ts'
import { changeLabel } from '../../web/src/lib/wiki.ts'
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
    if (typeof v === 'string' && (key === 'note' || key === 'title' || key === 'check')) texts.add(v)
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

// Round 2 of e2e Alex: what the server sends and the web shows as it came (a log line, a note under an app's
// name, a refusal) reads in Spanish too.
test('server texts the web shows as they come read in Spanish: log lines, notes, refusals', () => {
  const server = [
    connectKit({ mcpUrl: 'https://brain.example.com/mcp', brain: null }).agents[0]?.check ?? '',
    NAME_NOTE,
    ...REVIEW_LATER_IS_FOR_CURATORS,
    // Every kind of line the wiki log writes (src/domain/wiki: proposals, decide, undo, write, direct, purge,
    // protect; src/ops/import).
    'Applied at once: Tarifas 2026',
    'Approved: Tarifas 2026',
    'Partly approved: Tarifas 2026',
    'Approved by Ana with the key ci: Tarifas 2026',
    'Approved by Ana with the key "ci": Tarifas 2026',
    // Refusals of an undo that waited, of a server too busy, and of an import (v0.10).
    'Text was purged from this wiki while your undo waited; nothing was undone.',
    'Look at the change as it is now and undo it again, with the comment written anew.',
    'The server is busy with other changes and could not take this one; nothing was done.',
    'Try again in a few seconds. If it keeps happening, tell an administrator of this installation.',
    '"notas/a.md" says an agent reviewed it on +275760-09-13, which is not a date of the years 1 to 9999.',
    'Correct "agent-review-date" in its header, or take it off, and import again.',
    'Undone: Tarifas 2026',
    'Partly undone: Tarifas 2026 (1 waiting part discarded)',
    'Undone: Tarifas 2026 (3 waiting parts discarded)',
    'Written directly by Ana: Tarifas 2026',
    'Direct create: procesos/tarifas-2026',
    'Direct edit: procesos/tarifas-2026',
    'Direct move: procesos/tarifas-2026',
    'Direct status → retired: procesos/tarifas-2026',
    'Back to revision 3: procesos/tarifas-2026',
    'Purged revision 2, 3 of procesos/tarifas-2026',
    'Protected: procesos/tarifas-2026',
    'Imported from vault.zip',
    // Audit details (round 3, B10).
    'from 127.0.0.1',
    'contributor, by invitation',
    'Claude Code (127.0.0.1:43123), write, all brains, later ones too',
    'Claude Code (127.0.0.1:43123), read, 1 brain',
    'Laptop, write, 3 brains',
    'Ci, read, all brains',
    'wrong password from 127.0.0.1',
    '1 session',
    '2 other sessions ended',
    // Round 4 (B10).
    'contributor of growth',
    'Claude Code (127.0.0.1:43123 (this computer)), write, 1 brain',
    'Claude Code (127.0.0.1:43123 (this computer)), read, all brains, later ones too',
    'web from 127.0.0.1: Pixel&Pan rsc-brain at http://localhost:18091',
    'companion: Pixel&Pan rsc-brain at https://brain.example.com',
  ]
  setLocale('es')
  const english = server.filter((t) => !t || localizeMessage(t) === t)
  assert.deepEqual(english, [])
  assert.equal(localizeMessage('Applied at once: Tarifas 2026'), 'Aplicado al momento: Tarifas 2026')
})

test('what a revision changed reads in Spanish in the page history', () => {
  setLocale('es')
  const r = { status: 'stale' }
  assert.equal(changeLabel({ ...r, change: 'created' }), 'página creada')
  assert.equal(changeLabel({ ...r, change: 'status' }), 'estado → desactualizada')
  assert.equal(changeLabel({ ...r, change: 'restored', restoredFrom: 2 }), 'restaurada desde la revisión 2')
  assert.equal(
    T.wiki.revisionBy(1, changeLabel({ ...r, change: 'created' }), 'Ana'),
    'Revisión 1 · página creada por Ana',
  )
})

// «Las 1 revisiones»: a text that says one thing in English must not say several in Spanish. Each text is called
// with 1; when the English is singular, the Spanish must not put a plural word after the 1.
// Words that end in s and are singular too (or are not nouns), so «1 mes» or «1 análisis» is right.
const INVARIANT = 'más|mientras|después|mes|análisis|lunes|martes|miércoles|jueves|viernes|crisis|tesis|virus'
const PLURAL_AFTER_ONE = new RegExp(
  `(?:^|[^\\d.,])1 (?!(?:${INVARIANT})(?!\\p{L}))\\p{L}*(?:[^aeiouáéíóú\\s\\P{L}]es|[aeiouáéíóú]s)(?!\\p{L})|(?<!\\p{L})(?:las|los) 1(?![\\d\\p{L}])`,
  'iu',
)

test('the plural check knows Spanish: «1 mes» and «1 análisis» are right, «1 Páginas» is not', () => {
  for (const right of [
    'Hace 1 mes',
    '1 análisis',
    'el 1 lunes',
    '1 página',
    'Revisión 1 creada',
    '1 cerebro',
  ])
    assert.doesNotMatch(right, PLURAL_AFTER_ONE, right)
  for (const wrong of ['1 Páginas', 'Las 1 revisiones', '1 olvidadas', 'Reanudar (1 nuevos)', '1 canciones'])
    assert.match(wrong, PLURAL_AFTER_ONE, wrong)
})

// Texts only ever called with a number above one (a cap, «show all» of a list longer than a page), a size, an
// hour («a las 1»), or where the plural is right («1 de 3 elegidos»). activity.newWaiting takes the count as
// text and is checked with '1' below.
const MANY_ONLY = new Set([
  'overview.todayCapped',
  'settings.exportWorking',
  'admin.streamsOpen',
  'proposals.chosen',
  'profile.showAll',
  'wiki.showAll',
  'health.showAll',
  'proposals.approveAllIgnoring',
  'admin.scheduleText',
  'admin.noCopiesHow',
  'activity.quietSince',
  'activity.newWaiting',
  // Said only of a graph with more groups than it draws.
  'graph.largest',
  'graph.largestListed',
  'graph.mostLinked',
])

test('no Spanish text says several when the English says one', () => {
  const found: string[] = []
  const walk = (path: string, get: Getter) => {
    setLocale('en')
    const v = get()
    if (typeof v === 'function') {
      if (MANY_ONLY.has(path)) return
      for (const args of [[1], [1, 'Ana'], ['Ana', 1]]) {
        setLocale('en')
        const e = call(get, args)
        if (typeof e !== 'string' || /(?:^|[^\d.,])1 [a-z]+s\b/i.test(e)) continue
        setLocale('es')
        const s = call(get, args)
        if (typeof s === 'string' && PLURAL_AFTER_ONE.test(s)) found.push(`${path}: ${s}`)
      }
      return
    }
    if (v && typeof v === 'object')
      for (const k of Object.keys(v as object))
        walk(path ? `${path}.${k}` : k, () => (get() as Record<string, unknown>)[k])
  }
  walk('', () => T)
  assert.deepEqual([...new Set(found)], [])
  setLocale('es')
  assert.equal(T.wiki.allHistory(1), 'La revisión y sus diferencias')
  assert.equal(T.activity.resumeWith('1'), 'Reanudar (1 nuevo)')
  assert.match(T.activity.newWaiting('1'), /^Hay 1 evento nuevo\./)
})

test('a change from the web says so, in Spanish too, and a key is called a key (round 3, B09)', () => {
  assert.equal(T.review.by('Marta Soler', 'the web'), 'by Marta Soler, from the web')
  setLocale('es')
  assert.equal(T.review.by('Marta Soler', 'the web'), 'de Marta Soler, desde la web')
  assert.equal(T.review.by('Ana', 'ci'), 'de Ana con la clave ci')
})

test('an audit detail that lists several grants reads in Spanish, part by part (round 4, B10)', () => {
  setLocale('es')
  assert.equal(
    auditDetail('curator of growth, reader of support, administrator'),
    'curador de growth, lector de support, administrador',
  )
  assert.equal(auditDetail('with the key main of Hermes'), 'con la clave main de Hermes')
  assert.equal(
    auditDetail('web from 127.0.0.1: Pixel&Pan rsc-brain at http://localhost:18091'),
    'desde la web (127.0.0.1): Pixel&Pan rsc-brain en http://localhost:18091',
  )
  // Once «desde», the address in brackets (e2e Alex: «desde la web, desde 127.0.0.1» said it twice).
  assert.equal(
    auditDetail('companion from 10.0.0.2: Pixel&Pan rsc-brain at https://brain.example.com'),
    'desde rsc-factory (10.0.0.2): Pixel&Pan rsc-brain en https://brain.example.com',
  )
  assert.match(
    auditDetail('Claude Code (127.0.0.1:43123 (this computer)), write, 1 brain'),
    /\(este ordenador\)\), lectura y escritura, 1 cerebro$/,
  )
})
