// What an agent writes is in the wiki and waits for nobody (spec rsc-brain-trust-valid-keys, C8): no text of the web, in
// English or Spanish, of MCP, of the API's description or of the guides says that an applied change waits to be
// reviewed, nor offers to ask before applying. A proposal does wait, and an entry of the journal may have a review date:
// those may be said.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { it } from 'node:test'
import { ROUTES } from '../src/http/app.ts'
import { openapi } from '../src/http/openapi.ts'
import { INSTRUCTIONS } from '../src/mcp/instructions.ts'
import { TOOLS } from '../src/mcp/tools.ts'
import { T } from '../web/src/text.ts'

const SAYS_IT_WAITS = [
  /\breview(s|ed)? (it |them )?later\b/i,
  /\bunreviewed\b/i,
  /\bAsk first\b/,
  /\b(brain (that )?asks|set to ask|asking) first\b/i,
  /\bawait(s|ing)? (a )?review\b/i,
  /(?<!\bno )\bchanges? (that )?(waits?|waiting) (for (a )?review|to be reviewed)\b/i,
  /\bwaits? for you to look (it|them) over\b/i,
  /\besperan? que (le|les) eches un vistazo\b/i,
  /\b(nobody|no person|no one)( has| yet)* (reviewed|looked at|seen)\b/i,
  /\bkeeps? (it|them) or undo(es)?\b|\bkeeps or undoes\b/i,
  // «Revisar después de» is the date of an entry.
  /\brevis(ar|a|an)(lo|la|los|las)? después\b(?! de)/i,
  /\bsin revisar\b/i,
  /\bPreguntar antes\b|\bcerebro (que )?pregunta antes\b/,
  /\bcambios? (que )?(esperan?|esperando|pendientes?)( de)?( su| una| la)? revis/i,
  /\bninguna persona (lo|la) ha (mirado|revisado|visto)\b/i,
  /\bconserva(r|rlo|rlos)? o (lo |los )?deshace/i,
]
// A field of the API keeps its name for older clients: the name alone says nothing.
const waits = (text: string) => !/^[a-z]\w*$/.test(text) && SAYS_IT_WAITS.some((p) => p.test(text))

// Every text of a tree of values: what is said, not the names of its fields.
function* textsOf(v: unknown, at = ''): Generator<[string, string]> {
  if (typeof v === 'string') yield [at, v]
  else if (typeof v === 'function') yield [at, String(v)]
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) yield* textsOf(x, at ? `${at}.${k}` : k)
}
const found = (v: unknown) => [...textsOf(v)].filter(([, t]) => waits(t)).map(([at, t]) => `${at}: ${t}`)

it('the check knows such a text when it sees one, and lets the others be', () => {
  for (const bad of [
    'Review later',
    'Unreviewed',
    'What agents already changed in the wiki and nobody has reviewed yet, oldest first. Keep it, or undo it.',
    'They apply at once and a curator reviews them later',
    'Already in the wiki: a curator keeps or undoes them.',
    'Ask first',
    'Changes waiting for review',
    '12 changes by agents wait for you to look them over',
    '12 cambios de agentes esperan que les eches un vistazo',
    'An agent changed it and no person has looked at it yet.',
    'Revisar después',
    'Sin revisar',
    'Preguntar antes',
    'Cambios esperando revisión',
    'Ya están en la wiki: un curador los conserva o los deshace.',
  ])
    assert.ok(waits(bad), bad)
  for (const good of [
    'Changes to the wiki that wait for a curator. They are not in the wiki until a curator approves them.',
    'proposals waiting for approval',
    'Review after',
    'Revisar después de',
    'Always 0: no change waits for a review. It stays for older clients.',
  ])
    assert.ok(!waits(good), good)
})

it('C8: the web, in English', () => assert.deepEqual(found(T), []))

it('C8: the web, in Spanish', async () => {
  const es = JSON.parse(await readFile(new URL('../web/src/i18n/es.json', import.meta.url), 'utf8'))
  assert.deepEqual(found(es), [])
  assert.deepEqual(
    Object.keys(es.strings).filter((k) => waits(k)),
    [],
  )
})

it('C8: MCP and the description of the API', () => {
  assert.deepEqual(found({ TOOLS, INSTRUCTIONS }), [])
  assert.deepEqual(found(openapi(ROUTES, null)), [])
})

for (const guide of ['DOCS.md', 'README.md', 'web/README.md', 'docs/es/usar-la-web.md'])
  it(`C8: ${guide}`, async () => {
    const text = await readFile(new URL(`../${guide}`, import.meta.url), 'utf8')
    // Sentence by sentence, over the line breaks of the file; the name of a field, written as code, says nothing.
    const bad = text
      .replace(/`\w+`/g, '')
      .replace(/\s+/g, ' ')
      .split(/(?<=[.:;|]) /)
      .filter(waits)
    assert.deepEqual(bad, [])
  })
