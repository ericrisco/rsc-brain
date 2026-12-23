// Spec learning-memory D2: the start context in the order of what each thing is worth, with a gate of relevance, the part
// of the room that what is pinned may take, and the part the map has kept.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { fakeProvider } from '../helpers/meaning.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Item = {
  section: string
  kind: string
  id: string
  type: string
  title: string
  why: string
  score?: number
  factors?: Record<string, number | null>
}
type Context = {
  text: string
  chars: number
  included: Record<string, number>
  omitted: Record<string, number>
  items: Item[]
  max: number
  taskCut?: boolean
}
type Row = {
  id: string
  type?: string
  title: string
  text: string
  days?: number
  pinned?: boolean
  used?: number
  author?: string
}

describe('the start context by value', { skip: skipPg, timeout: 300_000 }, () => {
  let w: World
  const test = fakeProvider('test', 'fake-1')
  let ada: { id: string; key: string }
  let bo: { id: string; key: string }

  const brain = async (slug: string) => {
    await w.call(ada.key, 'POST', '/v1/brains', { slug, purpose: 'Value.' })
    await w.member(slug, bo.id, 'contributor')
    await w.call(ada.key, 'POST', `/v1/brains/${slug}/sessions`, { purpose: 'x' })
  }
  const entries = (slug: string, rows: Row[]) =>
    w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, pinned, lapse_from, created_at, updated_at, ev_for, ev_used)
       SELECT 'ent_' || b.slug || '_' || x.id, b.id, s.id, coalesce(x.type, 'fact'), 'e/' || x.id, x.title, x.text, coalesce(x.author, s.account_id), x.id,
              coalesce(x.pinned, false), d.at, d.at, d.at, 1 + coalesce(x.used, 0) * 0.5, coalesce(x.used, 0)
         FROM brains b JOIN sessions s ON s.brain_id = b.id,
              jsonb_to_recordset($2::jsonb) AS x(id text, type text, title text, text text, days numeric, pinned boolean, used int, author text),
              LATERAL (SELECT $1::timestamptz - make_interval(secs => coalesce(x.days, 0) * 86400) AS at) d WHERE b.slug = $3`,
      [w.now, JSON.stringify(rows), slug],
    )
  const pages = (slug: string, rows: Row[]) =>
    w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
       SELECT 'pg_' || b.slug || '_' || x.id, b.id, 'p/' || x.id, 'topic', x.title, '', x.text, $1, $1
         FROM brains b, jsonb_to_recordset($2::jsonb) AS x(id text, title text, text text) WHERE b.slug = $3`,
      [w.now, JSON.stringify(rows), slug],
    )
  const ask = async (
    slug: string,
    o: { task?: string; max?: number; key?: string } = {},
  ): Promise<Context> => {
    const q = new URLSearchParams({
      ...(o.task === undefined ? {} : { task: o.task }),
      ...(o.max === undefined ? {} : { max: String(o.max) }),
    })
    const r = await w.call(o.key ?? ada.key, 'GET', `/v1/brains/${slug}/context?${q}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Context
  }
  const bare = (i: Item) => i.id.replace(/^(pg|ent)_[a-z]+_/, '')
  const filler = (n: number, chars = 400): Row[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `f${i}`,
      title: `Other ${i}`,
      text: 'word '.repeat(chars / 5),
      days: 1 + i / 100,
    }))
  // How much of the text the blocks of some entries take.
  const taken = (c: Context, is: (i: Item) => boolean) =>
    c.items.filter(is).reduce((n, i) => {
      const from = c.text.indexOf(`<<<${i.kind} ${i.kind === 'page' ? 'address=' : `id=${i.id}`}`)
      return n + c.text.indexOf('<<<end>>>', from) + 9 - from
    }, 0)

  before(async () => {
    w = await world({ meaning: { test } })
    ada = await w.person('Ada', { isAdmin: true })
    bo = await w.person('Bo')
  })
  after(async () => w.close())

  it('what is not about the task stays out, however good it is; what is, goes in (CA-D2, D10)', async () => {
    await brain('gate')
    await entries('gate', [
      { id: 'loved', title: 'Coffee', text: 'The coffee machine leaks when it is full of water.', used: 40 },
      { id: 'plain', title: 'Harbour cranes', text: 'The harbour cranes are greased on Mondays.' },
      ...filler(30),
    ])
    const c = await ask('gate', { task: 'grease the harbour cranes when it rains' })
    const got = c.items.map(bare)
    assert.ok(got.includes('plain') && !got.includes('loved'), got.join())
    const own = c.items.find((i) => bare(i) === 'plain')
    const f = own?.factors as Record<string, number>
    assert.deepEqual(
      [own?.why, Object.keys(f).sort()],
      ['words', ['age', 'confidence', 'pinned', 'relevance', 'usefulness']],
    )
    const made = Object.values(f).reduce((a, b) => a * b, 1)
    assert.ok(Math.abs(made / Number(own?.score) - 1) < 0.002, `${made}, ${own?.score}`)
  })

  it('a word or two of a long task are enough', async () => {
    const task = `The harbour cranes. ${Array.from({ length: 60 }, (_, i) => `Other ${i}, matter${i}`).join('. ')}`
    await entries(
      'gate',
      Array.from({ length: 60 }, (_, i) => ({ id: `m${i}`, title: `Matter${i}`, text: 'x' })),
    )
    assert.ok((await ask('gate', { task, max: 128_000 })).items.some((i) => bare(i) === 'plain'))
  })

  it('what is pinned takes a quarter of the room when it is not about the task, and no more (CA-D6)', async () => {
    await brain('pins')
    await entries('pins', [
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `p${i}`,
        title: `Rule ${i}`,
        text: 'rule '.repeat(80),
        pinned: true,
      })),
      ...Array.from({ length: 60 }, (_, i) => ({
        id: `t${i}`,
        title: `Harbour ${i}`,
        text: 'crane '.repeat(70),
      })),
    ])
    const c = await ask('pins', { task: 'harbour crane', max: 16_000 })
    const size = taken(c, (i) => i.section === 'pinned')
    assert.ok(size > 2000 && size <= 4000, `${size} of ${c.max}`)
    assert.ok(
      c.items
        .filter((i) => i.section === 'pinned')
        .every((i) => i.why === 'priority' && !i.factors && i.score === undefined),
    )
    assert.ok(taken(c, (i) => i.section === 'about your task') > 7000)
  })

  it('with no task: the entries by what they are worth, and no page but in the map (CA-D8, D22)', async () => {
    await brain('none')
    await pages('none', [{ id: 'a', title: 'A page', text: 'Its whole text.' }])
    await entries('none', [
      { id: 'old', title: 'Old', text: 'x', days: 9 },
      { id: 'new', title: 'New', text: 'x', days: 1 },
      { id: 'step', type: 'step', title: 'Step', text: 'x', days: 0 },
      { id: 'note', type: 'note', title: 'Note', text: 'x', days: 15 },
      { id: 'fresh', type: 'note', title: 'Fresh', text: 'x', days: 1 },
      { id: 'loved', title: 'Loved', text: 'x', days: 20, used: 8 },
      { id: 'pin', type: 'note', title: 'Pin', text: 'x', days: 0.1, pinned: true },
    ])
    const c = await ask('none')
    // 5 to 1 for it, 1.67; 0.8 of a note, pinned, 1.2; facts, 1; a note of a day, 0.78, and of fifteen, 0.57; a step, 0.5.
    assert.deepEqual(c.items.map(bare), ['loved', 'pin', 'new', 'old', 'fresh', 'note', 'step'])
    assert.ok(
      c.items.every((i) => i.why === 'recent' && i.factors?.relevance === null && i.section === 'entries'),
    )
    assert.ok(!c.text.includes('Its whole text.') && c.text.includes('- p/a — A page'))
    assert.deepEqual((await ask('none')).items, c.items)
  })

  it('a task that is too long is cut, says so, and is searched by meaning too (CA-D9)', async () => {
    await brain('long')
    await pages('long', [{ id: 'stay', title: 'How long people wait', text: 'What makes viewers go.' }])
    const task = `audience ${'word '.repeat(600)}`
    assert.ok(task.length > 2000)
    let c = await ask('long', { task })
    assert.equal(c.taskCut, true)
    assert.match(c.text, /Your task has more than 2000 characters: only its start was used/)
    assert.equal((await ask('long', { task: 'audience' })).taskCut, undefined)
    const on = await w.callWeb(await w.web(ada.id), 'PUT', '/v1/admin/meaning', {
      provider: 'test',
      accept: true,
    })
    assert.equal(on.status, 200, on.text)
    const { embedRound } = await import('../../src/domain/meaning.ts')
    while ((await embedRound(w.db, { test }, w.clock)) > 0) {}
    c = await ask('long', { task })
    assert.deepEqual(
      c.items.map((i) => [bare(i), i.why]),
      [['stay', 'meaning']],
    )
    await w.callWeb(await w.web(ada.id), 'PUT', '/v1/admin/meaning', { enabled: false })
  })

  it('the map has an eighth of the room, or all it takes and the rest has what it leaves (CA-D23)', async () => {
    await brain('large')
    await brain('small')
    for (const [slug, n] of [
      ['large', 500],
      ['small', 5],
    ] as const) {
      await pages(
        slug,
        Array.from({ length: n }, (_, i) => ({
          id: `h${i}`,
          title: `Harbour ${i}`,
          text: 'crane '.repeat(60),
        })),
      )
      await entries(slug, filler(200))
    }
    const map = (c: Context) => /<<<map [^>]*>>>\n([\s\S]*?)<<<end>>>/.exec(c.text)?.[0].length ?? 0
    for (const task of [undefined, 'harbour crane']) {
      const c = await ask('large', { ...(task ? { task } : {}), max: 16_000 })
      assert.ok(map(c) >= 1900 && map(c) <= 2700, `${map(c)}, ${task}`)
      assert.ok(c.chars > 14_000 && c.chars <= 16_000, String(c.chars))
    }
    const c = await ask('small', { max: 16_000 })
    assert.equal(c.included.map, 5)
    assert.ok(c.chars > 14_000, String(c.chars))
    // Nothing else to say: the map goes on.
    await brain('maps')
    await pages(
      'maps',
      Array.from({ length: 500 }, (_, i) => ({ id: `h${i}`, title: `Harbour ${i}`, text: 'x' })),
    )
    const alone = await ask('maps', { max: 16_000 })
    assert.equal(alone.included.map, 500)
  })

  it('the last summary of who asks goes in by rule; those of others, by what they are worth (CA-D25)', async () => {
    await brain('sums')
    await entries('sums', [
      { id: 'mine', type: 'summary', title: 'Mine', text: 'x', days: 5, author: bo.id },
      { id: 'older', type: 'summary', title: 'Older', text: 'x', days: 9, author: bo.id },
      { id: 'hers', type: 'summary', title: 'Hers', text: 'x', days: 1 },
      { id: 'fact', title: 'Fact', text: 'x', days: 3 },
    ])
    const c = await ask('sums', { key: bo.key })
    assert.deepEqual(
      c.items.map((i) => [bare(i), i.section, i.why]),
      [
        ['mine', 'last summary', 'priority'],
        ['fact', 'entries', 'recent'],
        ['hers', 'entries', 'recent'],
        ['older', 'entries', 'recent'],
      ],
    )
  })
})
