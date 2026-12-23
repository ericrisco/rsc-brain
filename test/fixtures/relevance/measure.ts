// How a version answers the evaluation set: README.md, next to this.
import { embedRound } from '../../../src/domain/meaning.ts'
import { normalise, type Provider } from '../../../src/meaning/providers.ts'
import { type World, world } from '../../helpers/world.ts'
import { corpusPage } from '../company-corpus.ts'
import { CONCEPTS, DOCS, QUERIES } from './set.ts'

const plain = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
const STEMS = CONCEPTS.map((c) => plain(c).split(' '))

// Close in meaning: the same concepts, in the same proportion. A text with none points somewhere of its own.
export const concepts = (): Provider => ({
  name: 'test',
  model: 'concepts-1',
  async embed(texts) {
    return texts.map((t) => {
      const v = new Array(STEMS.length + 64).fill(0)
      let any = false
      for (const w of plain(t).split(/[^a-z0-9]+/))
        for (const [i, stems] of STEMS.entries())
          if (w.length > 2 && stems.some((s) => w.startsWith(s))) {
            v[i] += 1
            any = true
          }
      if (!any) v[STEMS.length + (t.length % 64)] = 1
      return normalise(v)
    })
  },
})

export async function relevanceBrain(o: { meaning: boolean; noise?: number }): Promise<{ w: World; key: string }> {
  const test = concepts()
  const w = await world(o.meaning ? { meaning: { test } } : {})
  try {
    return { w, key: await fill(w, test, o) }
  } catch (err) {
    await w.close()
    throw err
  }
}

async function fill(w: World, test: Provider, o: { meaning: boolean; noise?: number }): Promise<string> {
  const ada = await w.person('Ada', { isAdmin: true })
  await w.call(ada.key, 'POST', '/v1/brains', { slug: 'taller', purpose: 'A workshop.' })
  await w.call(ada.key, 'POST', '/v1/brains/taller/sessions', { purpose: 'x' })
  const noise = Array.from({ length: o.noise ?? 600 }, (_, i) => ({ ...corpusPage(i), id: `noise-${i}` }))
  await w.db.query(
    `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
     SELECT 'pg_' || x.id, b.id, x.address, x.type, x.title, x.summary, x.body, 'current', d.at, d.at
       FROM brains b, jsonb_to_recordset($2::jsonb) AS x(id text, address text, type text, title text, summary text, body text, days int),
            LATERAL (SELECT $1::timestamptz - make_interval(days => x.days) AS at) d WHERE b.slug = 'taller'`,
    [
      w.now,
      JSON.stringify([
        ...DOCS.filter((d) => d.kind === 'page').map((d) => ({
          id: d.id,
          address: `casa/${d.id}`,
          type: d.type,
          title: d.title,
          summary: '',
          body: d.text,
          days: d.days,
        })),
        ...noise.map((p) => ({ ...p, days: p.age })),
      ]),
    ],
  )
  await w.db.query(
    `INSERT INTO entries (id, brain_id, session_id, type, topic, title, content, author_id, norm_hash, lapse_from, created_at, updated_at)
     SELECT 'ent_' || x.id, b.id, s.id, x.type, 'casa/' || x.id, x.title, x.text, s.account_id, x.id, d.at, d.at, d.at
       FROM brains b JOIN sessions s ON s.brain_id = b.id, jsonb_to_recordset($2::jsonb) AS x(id text, type text, title text, text text, days int),
            LATERAL (SELECT $1::timestamptz - make_interval(days => x.days) AS at) d WHERE b.slug = 'taller'`,
    [w.now, JSON.stringify(DOCS.filter((d) => d.kind === 'entry'))],
  )
  if (o.meaning) {
    const on = await w.callWeb(await w.web(ada.id), 'PUT', '/v1/admin/meaning', { provider: 'test', accept: true })
    if (on.status !== 200) throw new Error(on.text)
    while ((await embedRound(w.db, { test }, w.clock)) > 0) {}
  }
  await w.db.query('ANALYZE')
  return ada.key
}

export type Measure = { places: Record<string, number> } // the place of each answer among the first 10; 0: not there

export async function measure(w: World, key: string): Promise<Measure> {
  const places: Record<string, number> = {}
  for (const { q, answer } of QUERIES) {
    const r = await w.call(key, 'GET', `/v1/search?brains=taller&limit=10&q=${encodeURIComponent(q)}`)
    if (r.status !== 200) throw new Error(r.text)
    const ids = (r.body.items as { id: string }[]).map((h) => h.id.replace(/^(pg|ent)_/, ''))
    places[q] = ids.indexOf(answer) + 1
  }
  return { places }
}

export function sum(m: Measure, half: 'tune' | 'test', group?: string): { hits: number; of: number; mrr: number } {
  const own = QUERIES.filter((x) => x.half === half && (!group || x.group === group)).map((x) => m.places[x.q] ?? 0)
  return {
    hits: own.filter((n) => n > 0 && n <= 5).length,
    of: own.length,
    mrr: Math.round((1000 * own.reduce((s, n) => s + (n > 0 ? 1 / n : 0), 0)) / own.length) / 1000,
  }
}
