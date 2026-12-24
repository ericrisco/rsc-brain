// The optional extensions search can use (spec v0.6 «Búsqueda»): pg_search ranks by BM25 and pgvector compares
// meaning with its operator. Neither is required: without them search works as before. Migrations never create
// them (the app's role is not a superuser); an administrator does, and rsc-brain uses what it finds. The BM25
// indexes are made here, after every migration, whenever pg_search is there and they are not: an extension
// added later is used from the next start.
import type { Db } from './db.ts'

export type SearchFeatures = { bm25: boolean; vector: boolean }

// What each table is ranked by: its title, and the rest of its words, each read three ways (plain, as Spanish
// and as English word forms, all without accents), as the text search of PostgreSQL reads them.
const FORMS = [
  ['', ''],
  ['_es', ", 'stemmer=spanish'"],
  ['_en', ", 'stemmer=english'"],
] as const
// The text is one expression per table (migration 0026); a query names it exactly as the index does, with the
// alias of its table (`x.`) in front of each column.
const TEXT = {
  pages: (x: string) => `public.brain_page_text(${x}address, ${x}summary, ${x}body, ${x}tags)`,
  entries: (x: string) => `public.brain_entry_text(${x}topic, ${x}content, ${x}tags)`,
} as const
export type Bm25Table = keyof typeof TEXT
export const BM25_TABLES = Object.keys(TEXT) as Bm25Table[]

export const bm25Expr = (t: Bm25Table, part: 'title' | 'text', x = ''): string =>
  part === 'title' ? `${x}title` : TEXT[t](x)

const fields = (t: Bm25Table): string[] =>
  FORMS.flatMap(([suffix, stem]) => [
    `(${bm25Expr(t, 'title')}::pdb.simple('alias=title${suffix}', 'ascii_folding=true'${stem}))`,
    `(${bm25Expr(t, 'text')}::pdb.simple('alias=text${suffix}', 'ascii_folding=true'${stem}))`,
  ])

// The fields a query reads, by alias.
export const BM25_FIELDS = FORMS.flatMap(([suffix]) => [
  { part: 'title' as const, alias: `title${suffix}` },
  { part: 'text' as const, alias: `text${suffix}` },
])

const installed = async (db: Db): Promise<Set<string>> =>
  new Set(
    (
      await db.query<{ extname: string }>(
        "SELECT extname FROM pg_extension WHERE extname IN ('pg_search', 'vector')",
      )
    ).map((r) => r.extname),
  )

// Makes the BM25 index of each table when pg_search is installed and the index is not there yet. Safe to run
// at any time: with nothing to do it only reads the catalogue.
export async function ensureSearchIndexes(db: Db): Promise<string[]> {
  if (!(await installed(db)).has('pg_search')) return []
  const made: string[] = []
  for (const t of BM25_TABLES) {
    const name = `${t}_bm25`
    const there = await db.one<{ table: string | null; index: string | null }>(
      'SELECT to_regclass($1)::text AS table, to_regclass($2)::text AS index',
      [t, name],
    )
    if (!there?.table || there.index) continue
    await db.query(`CREATE INDEX ${name} ON ${t} USING bm25 (id, ${fields(t).join(', ')})`)
    made.push(name)
  }
  return made
}

// A migration that writes many pages leaves their words in the list of what is still to be put in the text index
// (0049). Searches read that list too, only slower. This puts them in, while the server works; with nothing in it, it
// does nothing.
export async function tidySearch(db: Db): Promise<void> {
  await db.query("SELECT gin_clean_pending_list('pages_search')")
}

const known = new WeakMap<object, Promise<SearchFeatures>>()
const forced = new WeakMap<object, Partial<SearchFeatures>>()

async function detect(db: Db): Promise<SearchFeatures> {
  const ext = await installed(db)
  const idx = await db.one<{ p: string | null; e: string | null }>(
    "SELECT to_regclass('pages_bm25')::text AS p, to_regclass('entries_bm25')::text AS e",
  )
  return { bm25: ext.has('pg_search') && Boolean(idx?.p && idx?.e), vector: ext.has('vector') }
}

// What this database offers, found once per pool (at start and on the first search) and kept. A moment without an answer
// (no connection free) is not kept: search goes on without the extensions, and it is asked again the next time.
export async function searchFeatures(db: Db): Promise<SearchFeatures> {
  let f = known.get(db)
  if (!f) {
    f = detect(db)
    known.set(db, f)
  }
  const asked = f
  const found = await asked.catch(() => {
    if (known.get(db) === asked) known.delete(db)
    return { bm25: false, vector: false }
  })
  const off = forced.get(db)
  return { bm25: found.bm25 && off?.bm25 !== false, vector: found.vector && off?.vector !== false }
}

// Something failed with what was found (an index dropped since): look again next time.
export function forgetSearchFeatures(db: Db): void {
  known.delete(db)
}

// Turns a feature off for one pool whatever is installed: how the tests try a database with pg_search but
// without pgvector, which this release of pg_search cannot be installed without.
export function limitSearchFeatures(db: Db, off: Partial<SearchFeatures>): void {
  forced.set(db, off)
}
