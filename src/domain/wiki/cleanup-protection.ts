// A person protected a page, and a cleanup with their permission merges it into one that is not: the page that stays is
// protected as that one was, by the same person and since then, or what they protected would be open to any key from then on
// (spec rsc-brain-cleanup-with-permission). It is kept beside the change, and undoing the change takes it back. A key never
// takes off the protection that a person gave.
import type { Db } from '../../db/db.ts'

// `on`: the change protected the page; else, undoing one, it is not protected any more. With who had protected it and when, to
// the last digit: how it is told from what a person said of the page since.
export type Guard = { pageId: string; on: boolean; by: string | null; at: string | null }

const AS_IT_WAS =
  'p.protected AND p.protected_by IS NOT DISTINCT FROM x.by AND p.protected_at IS NOT DISTINCT FROM x.at'

// `from` is merged into `into`. Null when there is nothing to pass on.
export async function passProtection(db: Db, from: string, into: string): Promise<Guard | null> {
  const r = await db.one<{ by: string | null; at: string | null }>(
    `UPDATE pages p SET protected = true, protected_by = y.protected_by, protected_at = y.protected_at FROM pages y
      WHERE p.id = $2 AND NOT p.protected AND y.id = $1 AND y.protected RETURNING p.protected_by AS by, p.protected_at::text AS at`,
    [from, into],
  )
  return r ? { pageId: into, on: true, ...r } : null
}

export async function keepProtection(
  db: Db,
  brainId: string,
  changeId: string,
  guards: Guard[],
): Promise<void> {
  if (guards.length > 0)
    await db.query(
      `INSERT INTO cleanup_protection (brain_id, change_id, page_id, "on", protected_by, protected_at)
       SELECT $1, $2, x."pageId", x."on", x.by, x.at FROM jsonb_to_recordset($3::jsonb) x("pageId" text, "on" boolean, by text, at timestamptz)`,
      [brainId, changeId, JSON.stringify(guards)],
    )
}

// Once these pages of a change are put back. What a person said of their protection since holds. Says what it did, for when the
// undo is a change too. A page that takes the place of another by that one's state (`status`) is no part of the change: it goes
// by whether any of its pages is superseded by it now.
export async function protectionBack(db: Db, changeId: string, pages: string[]): Promise<Guard[]> {
  const its = (on: boolean) =>
    `(SELECT c.page_id, c.protected_by AS by, c.protected_at AS at FROM cleanup_protection c
       WHERE c.change_id = $1 AND c."on" = ${on} AND (c.page_id = ANY($2)
         OR (NOT EXISTS (SELECT 1 FROM wiki_change_parts w WHERE w.change_id = $1 AND w.page_id = c.page_id)
             AND ${on ? 'NOT ' : ''}EXISTS (SELECT 1 FROM wiki_change_parts w JOIN pages p ON p.id = w.page_id
                         WHERE w.change_id = $1 AND p.superseded_by = c.page_id)))) x`
  const off = await db.query<Omit<Guard, 'on'>>(
    `UPDATE pages p SET protected = false, protected_by = NULL, protected_at = NULL FROM ${its(true)}
      WHERE p.id = x.page_id AND ${AS_IT_WAS} RETURNING p.id AS "pageId", x.by, x.at::text AS at`,
    [changeId, pages],
  )
  const on = await db.query<Omit<Guard, 'on'>>(
    `UPDATE pages p SET protected = true, protected_by = x.by, protected_at = x.at FROM ${its(false)}
      WHERE p.id = x.page_id AND NOT p.protected RETURNING p.id AS "pageId", x.by, x.at::text AS at`,
    [changeId, pages],
  )
  return [...off.map((g) => ({ ...g, on: false })), ...on.map((g) => ({ ...g, on: true }))]
}
