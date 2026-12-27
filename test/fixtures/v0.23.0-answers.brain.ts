// A brain with some of everything, always the same, and what a server answers of it to whoever compiles, cares for the wiki
// or looks at how the memory is used. v0.23.0 was asked (v0.23.0-answers.make.ts, which says how), and what it said is in
// v0.23.0-answers.json; the server of today is asked by test/sleep/as-v0230.test.ts. So this file runs in both: it goes by
// what v0.23.0 has of the database and of the helpers. Every name and text is made up.
import type { World } from '../helpers/world.ts'

const DAY = 86_400_000
// No more than are given with what is compiled (40), or which of them are given would be a matter of chance.
const PAGES = 44
const ENTRIES = 170
const TYPES = ['note', 'learning', 'decision', 'summary', 'correction', 'fact', 'step']

// What is asked, in this order: a small report remembers what it gave.
const COMPILE = [4000, 9000, 60_000]
const HEALTH = ['', '?limit=200', '?limit=3', '?kind=broken&limit=2&offset=1', '?kind=marked&limit=5']

export type Answers = Record<string, unknown>
export type Asked = {
  slug: string
  // Each answer, by who asked and what: «agent GET wiki/health?small=1».
  answers: () => Promise<Answers>
}

export async function brainOf0230(w: World): Promise<Asked> {
  let x = 7919
  const chance = () => {
    x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff
    return x / 0x7fffffff
  }
  const some = (n: number) => Math.floor(chance() * n)
  const cora = await w.person('Cora')
  const cole = await w.person('Cole')
  const web = await w.web(cora.id)
  // Another brain of the same people has the same addresses, and says other things.
  for (const slug of ['same', 'other']) {
    const r = await w.call(cora.key, 'POST', '/v1/brains', { slug, purpose: 'To compare.' })
    if (r.status !== 201) throw new Error(r.text)
    await w.member(slug, cole.id, 'contributor')
  }
  const idOf = async (sql: string, params: unknown[]) => String((await w.db.one(sql, params))?.id)
  const brains = [
    await idOf('SELECT id FROM brains WHERE slug = $1', ['same']),
    await idOf('SELECT id FROM brains WHERE slug = $1', ['other']),
  ] as const
  const credential = (account: string, kind: string) =>
    idOf('SELECT id FROM credentials WHERE account_id = $1 AND kind = $2 ORDER BY id LIMIT 1', [account, kind])
  const [byWeb, byKey] = [await credential(cora.id, 'web'), await credential(cole.id, 'token')]
  const now = w.clock().getTime()
  const ago = (days: number) => new Date(now - days * DAY)
  const when = () => new Date(now - some(300) * DAY - some(100_000))
  const later = (d: Date) => new Date(Math.min(now, d.getTime() + some(100) * DAY))

  const addressOf = (i: number) => `${['p/', 'a-b/', 'sales', 'x/y/'][i % 4]}${i}`
  for (const [k, brain] of brains.entries()) {
    for (let i = 0; i < PAGES; i++) {
      const [id, at] = [`pg_${k}_${String(i).padStart(3, '0')}`, when()]
      const body = [
        'Text',
        chance() < 0.3 ? `[[${addressOf(some(PAGES))}]]` : '',
        chance() < 0.3 ? `[[none/x${some(9)}]]` : '',
        chance() < 0.06 ? 'l'.repeat(21_000 + some(900)) : '',
      ].join(' ')
      const status = chance() < 0.12 ? 'retired' : chance() < 0.2 ? 'stale' : 'current'
      await w.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at, status, protected, ev_for, ev_against)
         VALUES ($1, $2, $3, 'topic', $4, 'About it.', $5, $6, $6, $7, $8, $9, $10)`,
        [
          id,
          brain,
          addressOf(i),
          chance() < 0.2 ? `Same title ${some(3)}` : `Subject word${i} harbour`,
          body,
          at,
          status,
          chance() < 0.1,
          1 + some(4),
          1 + some(2),
        ],
      )
      const addresses = [addressOf(i), ...(chance() < 0.2 ? [`old/${i}`] : [])]
      for (const a of addresses)
        await w.db.query(
          'INSERT INTO page_addresses (brain_id, address, page_id, created_at) VALUES ($1, $2, $3, $4)',
          [brain, a, id, at],
        )
      for (const [, to] of body.matchAll(/\[\[(none[^\]]+)\]\]/g))
        await w.db.query(
          "INSERT INTO page_links (brain_id, from_page, kind, to_address) VALUES ($1, $2, 'mentions', $3)",
          [brain, id, to],
        )
    }
    for (let i = 0; i < 40; i++) {
      const [a, b] = [some(PAGES), some(PAGES)].map((n) => `pg_${k}_${String(n).padStart(3, '0')}`)
      if (a !== b)
        await w.db.query(
          'INSERT INTO page_links (brain_id, from_page, kind, to_page) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
          [brain, a, i % 5 === 0 ? 'contradicts' : 'related', b],
        )
    }
  }

  const [mine] = brains
  const session = 'ses_same'
  await w.db.query(
    'INSERT INTO sessions (id, brain_id, account_id, credential_id, opened_at, last_activity_at) VALUES ($1, $2, $3, $4, $5, $5)',
    [session, mine, cole.id, byKey, ago(1)],
  )
  const entryId = (i: number) => `ent_${String((i * 7919) % 100_003).padStart(6, '0')}`
  const topics = new Set<string>()
  for (let i = 0; i < ENTRIES; i++) {
    const [id, type] = [entryId(i), TYPES[some(TYPES.length)] as string]
    const revisions = chance() < 0.3 ? 2 + some(2) : 1
    const at = when()
    const changed = revisions > 1 ? later(at) : at
    const named = addressOf(some(PAGES))
    const says = [
      'nothing here',
      `see [[${named}]].`,
      `about ${named}, so`,
      `pre${named}post`,
      `(${named}) and ${addressOf(some(PAGES))}`,
      `old/${some(PAGES)} 😀`,
    ][some(6)]
    const state = chance() < 0.1 ? 'forgotten' : 'active'
    const about = addressOf(some(PAGES))
    const topic =
      chance() < 0.3 && state === 'active' && !['summary', 'correction'].includes(type) && !topics.has(about)
        ? about
        : null
    if (topic) topics.add(topic)
    const useful = chance() < 0.3
    const refs =
      type !== 'correction'
        ? chance() < 0.3
          ? [`page:${addressOf(some(PAGES))}`]
          : []
        : chance() < 0.5
          ? [`entry:${entryId(some(i + 1))}`]
          : [`page:${addressOf(some(PAGES))}`]
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, credential_id, norm_hash, revision,
                            created_at, updated_at, lapse_from, state, compiled, refs, ev_for, ev_against, superseded_by, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $13, $14, $15, $16, $17, $18, $19, $20)`,
      [
        id,
        mine,
        session,
        type,
        topic,
        `Title ${i} harbour word${some(PAGES)}`,
        `${says}${' w'.repeat(some(i % 25 === 0 ? 2500 : 120))}`,
        type === 'correction' ? cora.id : cole.id,
        type === 'correction' || chance() < 0.3 ? byWeb : byKey,
        `h${i}`,
        revisions,
        at,
        changed,
        state,
        chance() < 0.4,
        refs,
        useful ? 9 - some(4) : 1,
        1 + some(2),
        i > 0 && chance() < 0.08 ? entryId(some(i)) : null,
        chance() < 0.1 ? new Date(now + (some(20) - 10) * DAY) : null,
      ],
    )
    if (revisions > 1 || chance() < 0.7)
      for (let r = 1; r <= revisions; r++)
        await w.db.query(
          `INSERT INTO entry_revisions (entry_id, revision, type, title, content, author_id, credential_id, created_at)
           VALUES ($1, $2, 'note', 't', 'c', $3, $4, $5)`,
          [id, r, cole.id, chance() < 0.5 ? byWeb : byKey, r === revisions ? changed : at],
        )
    if (useful)
      for (let j = 0; j < 2 + some(3); j++)
        await w.db.query(
          "INSERT INTO evidence_guards (evidence_key, item_id, lane, brain_id, state, used_at) VALUES ($1, $2, 'use', $3, 'used', $4)",
          [`k${j}`, id, mine, ago(1)],
        )
    if (chance() < 0.1)
      await w.db.query('INSERT INTO page_sources (page_id, entry_id) VALUES ($1, $2)', [
        `pg_0_${String(some(PAGES)).padStart(3, '0')}`,
        id,
      ])
    for (const [kind, item] of [
      ['entry', id],
      ['page', `pg_0_${String(some(PAGES)).padStart(3, '0')}`],
    ]) {
      const said = ago(some(120))
      if (chance() < 0.15)
        await w.db.query(
          `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, account_id, day, note, cause, at)
           VALUES ($1, $2, $3, 'misleading', 'against', 1, $4, $5, $6::timestamptz::date, 'It is not so.', $4, $6)`,
          [mine, kind, item, `m${i}`, cole.id, said],
        )
    }
  }
  // What a person corrected of a page, and of an entry, after each was marked; and of another entry, before.
  for (const [i, [kind, item, ref, days]] of (
    [
      ['page', 'pg_0_005', `page:${addressOf(5)}`, 10],
      ['entry', entryId(1), `entry:${entryId(1)}`, 10],
      ['entry', entryId(2), `entry:${entryId(2)}`, 30],
    ] as const
  ).entries()) {
    await w.db.query(
      `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, evidence_key, account_id, day, note, cause, at)
       VALUES ($1, $2, $3, 'misleading', 'against', 1, $4, $5, $6::timestamptz::date, 'Nor this.', $4, $6)`,
      [mine, kind, item, `said${i}`, cole.id, ago(20)],
    )
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, refs, created_at, updated_at)
       VALUES ($1, $2, $3, 'correction', $4, 'It is so.', $5, $6, $1, $7, $8, $8)`,
      [`ent_said${i}`, mine, session, `Said ${i}`, cora.id, byWeb, [ref], ago(days)],
    )
  }
  // Sessions of the last weeks that said what they used, and what they were shown.
  for (let i = 0; i < 24; i++) {
    const [id, at] = [`ses_w${String(i).padStart(2, '0')}`, ago(some(80))]
    await w.db.query(
      `INSERT INTO sessions (id, brain_id, account_id, credential_id, opened_at, last_activity_at, closed_at, status, declared)
       VALUES ($1, $2, $3, $4, $5, $5, $5, 'closed_no_summary', $6)`,
      [id, mine, cole.id, byKey, at, chance() < 0.7],
    )
    for (let j = 0; j < 5; j++) {
      const page = j % 2 === 0
      await w.db.query(
        `INSERT INTO session_items (session_id, brain_id, item_kind, item_id, item_type, via, origin, closed_at, week, used)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, date_trunc('week', $8::timestamptz AT TIME ZONE 'UTC')::date, $9)`,
        [
          id,
          mine,
          page ? 'page' : 'entry',
          page ? `pg_0_00${j}` : entryId(j),
          page ? 'topic' : 'note',
          j < 3 ? 'words' : 'recent',
          page ? 'page_reviewed' : 'entry',
          at,
          chance() < 0.4,
        ],
      )
    }
  }
  // Some that are fine as they are, and a change that waits for a person.
  const health = (await w.callWeb(web, 'GET', '/v1/brains/same/wiki/health?limit=200')).body as Record<
    string,
    Record<string, unknown>[]
  >
  const fine = async (kind: string, item: Record<string, unknown>) => {
    const r = await w.callWeb(web, 'POST', '/v1/brains/same/wiki/health/ok', {
      kind,
      ok: true,
      items: [item],
      reason: 'So it is.',
      checkedAt: health.checkedAt,
    })
    if (r.status !== 200) throw new Error(r.text)
  }
  await fine('orphans', { address: health.orphans?.[0]?.address })
  await fine('stale', { address: health.stale?.[1]?.address })
  await fine('broken', { address: health.broken?.at(-1)?.from, other: health.broken?.at(-1)?.to })
  const pair = health.similarTitles?.at(-1)
  await fine('similarTitles', { address: pair?.a, other: pair?.b })
  await w.db.query(
    `INSERT INTO proposals (id, brain_id, author_id, credential_id, title, status, created_at)
     VALUES ('prp_same', $1, $2, $3, 'It waits', 'pending', $4)`,
    [mine, cole.id, byKey, ago(1)],
  )
  await w.db.query(
    "INSERT INTO proposal_ops (proposal_id, idx, op, status) VALUES ('prp_same', 1, $1, 'pending')",
    [JSON.stringify({ op: 'edit', address: health.orphans?.[2]?.address, body: 'Another.', baseRevision: 1 })],
  )
  // Once what is here has settled: what the look above left behind is not asked again.
  w.advance(60_000)
  const names = new Map([
    [cora.id, 'Cora'],
    [cole.id, 'Cole'],
    [mine, 'the brain'],
    [byWeb, 'the web of Cora'],
    [byKey, 'the key of Cole'],
  ])
  const answers = async () => {
    const out: Answers = {}
    const ask = async (who: 'agent' | 'curator', path: string) => {
      const url = `/v1/brains/same/${path}`
      const r = who === 'agent' ? await w.call(cole.key, 'GET', url) : await w.callWeb(web, 'GET', url)
      if (r.status !== 200) throw new Error(`${path}: ${r.text}`)
      let { text } = r
      for (const [id, name] of names) text = text.replaceAll(id, name)
      out[`${who} GET ${path}`] = JSON.parse(text)
    }
    for (const size of COMPILE) await ask('agent', `wiki/compile?maxChars=${size}`)
    await ask('curator', 'wiki/health')
    for (const q of HEALTH) await ask('agent', `wiki/health${q}`)
    await ask('agent', 'wiki/health?small=1')
    for (const q of ['', '?weeks=4', '?weeks=52']) await ask('curator', `memory/health${q}`)
    await ask('curator', 'overview')
    return out
  }
  return { slug: 'same', answers }
}

// The pages an entry names came in any order in v0.23.0: they are compared by their addresses.
export const inOrder = (a: Answers): Answers =>
  Object.fromEntries(
    Object.entries(a).map(([k, v]) => {
      if (!k.includes('wiki/compile')) return [k, v]
      const pack = v as { pages: { address: string }[] }
      return [k, { ...pack, pages: [...pack.pages].sort((x, y) => (x.address < y.address ? -1 : 1)) }]
    }),
  )
