// The optional extension search can use (spec v0.6 «Búsqueda»): pgvector compares meaning with its operator. It is not
// required: without it closeness is worked out another way. Migrations never create it (the app's role is not a
// superuser); an administrator does, and rsc-brain uses what it finds.
import type { Db } from './db.ts'

export type SearchFeatures = { vector: boolean }

const known = new WeakMap<object, Promise<SearchFeatures>>()
const forced = new WeakMap<object, Partial<SearchFeatures>>()

const detect = async (db: Db): Promise<SearchFeatures> => ({
  vector: (await db.query("SELECT 1 FROM pg_extension WHERE extname = 'vector'")).length > 0,
})

// What this database offers, found once per pool (at start and on the first search) and kept. A moment without an answer
// (no connection free) is not kept: search goes on without the extension, and it is asked again the next time.
export async function searchFeatures(db: Db): Promise<SearchFeatures> {
  let f = known.get(db)
  if (!f) {
    f = detect(db)
    known.set(db, f)
  }
  const asked = f
  const found = await asked.catch(() => {
    if (known.get(db) === asked) known.delete(db)
    return { vector: false }
  })
  return { vector: found.vector && forced.get(db)?.vector !== false }
}

// Turns a feature off for one pool whatever is installed: how the tests compare a search with pgvector and without it.
export function limitSearchFeatures(db: Db, off: Partial<SearchFeatures>): void {
  forced.set(db, off)
}
