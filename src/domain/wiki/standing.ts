// Whether what a Sleep did in a page is there still (spec rsc-brain-sleep, S9, S15). One rule, for what is told of it
// (sleep-told.ts) and for the undo of all of it (undo-sleep.ts), so that none of them offers, names or leaves out a page that
// the other does not. What a change did in a page stands:
//   - while nobody undid it, or when what undid it was undone in turn, by anybody;
//   - or when the page has its text again, however it came back: a revision restored from the history, or what a purge left;
//     written over since or not. A page that a change made, and that was taken away, is no more whatever its text is: it
//     stands while it is not retired.
//
// Standing is not being as the Sleep left it: what somebody else restored, or wrote over, was changed after it, and is
// undone when they say so (undo.ts).
import type { Db } from '../../db/db.ts'

// What a change did in a page: the revision it left it at, and the one that undid it, the last time.
export type Did = { page: string; created: boolean; applied: boolean; after: number; undoneAt: number | null }
type Page = {
  id: string
  revision: number
  retired: boolean
  // The last revision was purged.
  purged: boolean
  // The revisions that put another one back, and which.
  back: Map<number, number>
  // All that changes did in it, by the revision they left it at: an undo that a key made is one of them.
  did: Map<number, { applied: boolean; undoneAt: number | null }>
}

export type Pages = {
  stands(p: Did): boolean
  // The last revision was purged, and the page shows an earlier one that nobody put there.
  purged(page: string): boolean
  // One of them was undone now, with a new revision; `restores`: the one it put back, unless the page was taken away.
  undone(p: Did, revision: number, restores: number | null, retired: boolean): void
}

export async function pagesNow(db: Db, ids: string[]): Promise<Pages> {
  type Row = Omit<Page, 'back' | 'did'> & {
    back: [number, number][]
    did: [number, boolean, number | null][]
  }
  const rows = ids.length
    ? await db.query<Row>(
        `SELECT p.id, p.revision, p.status = 'retired' AS retired, r.purged_at IS NOT NULL AS purged,
                ARRAY(SELECT json_build_array(b.revision, b.restores) FROM page_revisions b
                       WHERE b.page_id = p.id AND b.restores IS NOT NULL) AS back,
                ARRAY(SELECT json_build_array(x.revision_after, x.state = 'applied', x.undo_revision) FROM wiki_change_parts x
                       WHERE x.page_id = p.id) AS did
           FROM pages p JOIN page_revisions r ON r.page_id = p.id AND r.revision = p.revision WHERE p.id = ANY($1)`,
        [ids],
      )
    : []
  const pages = new Map(
    rows.map((r): [string, Page] => [
      r.id,
      {
        ...r,
        back: new Map(r.back),
        did: new Map(r.did.map(([after, applied, undoneAt]) => [after, { applied, undoneAt }])),
      },
    ]),
  )
  // The revisions its text comes from: the one it shows, what that one put back or was written over, and so on. Of a page that
  // a purge left with no text at all, none.
  const texts = new Map<string, Set<number>>()
  const textOf = (p: Page): Set<number> => {
    const had = texts.get(p.id)
    if (had) return had
    const text = new Set<number>()
    for (
      let n = p.purged && !p.back.has(p.revision) ? 0 : p.revision;
      n > 0 && !text.has(n);
      n = p.back.get(n) ?? n - 1
    )
      text.add(n)
    texts.set(p.id, text)
    return text
  }
  // Each undo comes after what it undid, so this ends. What a person undid in the web is no change: nobody undoes that undo.
  const holds = (p: Page, x: { applied: boolean; undoneAt: number | null }): boolean => {
    if (x.applied) return true
    const by = x.undoneAt === null ? undefined : p.did.get(x.undoneAt)
    return by !== undefined && !holds(p, by)
  }
  return {
    stands(x) {
      const p = pages.get(x.page)
      if (x.applied || !p) return x.applied
      return holds(p, x) || (x.created ? !p.retired : textOf(p).has(x.after))
    },
    purged: (id) => pages.get(id)?.purged ?? false,
    undone(x, revision, restores, retired) {
      const p = pages.get(x.page) as Page
      if (restores !== null) p.back.set(revision, restores)
      p.did.set(x.after, { applied: false, undoneAt: revision })
      Object.assign(p, { revision, retired, purged: false })
      texts.delete(p.id)
    },
  }
}
