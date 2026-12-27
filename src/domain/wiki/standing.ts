// Whether what a Sleep did in a page is there still (spec rsc-brain-sleep, S9, S15). One rule, for what is told of it
// (sleep-told.ts) and for the undo of all of it (undo-sleep.ts), so that none of them offers, names or leaves out a page that
// the other does not: a change that nobody undid stands, and one that was undone stands again when its page has its text,
// whoever brought it back and however (the undo of that undo, a revision restored from the history), written over since or
// not. A page that a change made, and that was taken away, is no more whatever its text is: it stands while it is not retired.
//
// Standing is not being as the Sleep left it: what somebody else brought back, or wrote over, was changed after it, and is
// undone when they say so (undo.ts).
import type { Db } from '../../db/db.ts'

// The page now. `text`: the revisions its text comes from: the one it shows, what that one put back or was written over, and
// so on. Of one that a purge left with no text at all, none.
export type Shown = { text: ReadonlySet<number>; retired: boolean }
// `back`: the revisions that put another one back, and which.
type Page = {
  id: string
  revision: number
  status: string
  purged: boolean
  back: ReadonlyMap<number, number>
}

export type Pages = {
  shown(page: string): Shown | undefined
  // The last revision was purged, and the page shows an earlier one that nobody put there.
  purged(page: string): boolean
  // It was written once more: as a revision was, or, with none, taken away.
  wrote(page: string, revision: number, restores: number | null, retired: boolean): void
}

export async function pagesNow(db: Db, ids: string[]): Promise<Pages> {
  const rows = ids.length
    ? await db.query<{
        id: string
        revision: number
        status: string
        purged: boolean
        back: [number, number][]
      }>(
        `SELECT p.id, p.revision, p.status, r.purged_at IS NOT NULL AS purged,
                ARRAY(SELECT json_build_array(b.revision, b.restores) FROM page_revisions b
                       WHERE b.page_id = p.id AND b.restores IS NOT NULL) AS back
           FROM pages p JOIN page_revisions r ON r.page_id = p.id AND r.revision = p.revision WHERE p.id = ANY($1)`,
        [ids],
      )
    : []
  const pages = new Map(rows.map((r): [string, Page] => [r.id, { ...r, back: new Map(r.back) }]))
  const cache = new Map<string, Shown>()
  return {
    shown(id) {
      const p = pages.get(id)
      if (!p) return undefined
      const had = cache.get(id)
      if (had) return had
      const text = new Set<number>()
      const empty = p.purged && !p.back.has(p.revision)
      for (let n = empty ? 0 : p.revision; n > 0 && !text.has(n); n = p.back.get(n) ?? n - 1) text.add(n)
      const shown = { text, retired: p.status === 'retired' }
      cache.set(id, shown)
      return shown
    },
    purged: (id) => pages.get(id)?.purged ?? false,
    wrote(id, revision, restores, retired) {
      const p = pages.get(id) as Page
      const back = new Map(p.back)
      if (restores !== null) back.set(revision, restores)
      pages.set(id, { ...p, revision, status: retired ? 'retired' : 'current', purged: false, back })
      cache.delete(id)
    },
  }
}

// `after`: the revision that the change left its page at.
export const stands = (
  p: { applied: boolean; created: boolean; after: number },
  now: Shown | undefined,
): boolean => p.applied || (now !== undefined && (p.created ? !now.retired : now.text.has(p.after)))
