// What was done, said, with «Undo» beside it for some seconds. The change is made already: undoing it sends the opposite
// one, which passes the same checks on the server and is one more line of the audit.
import { useEffect, useRef } from 'preact/hooks'
import { api } from '../../api/index.ts'
import { type Managed, type Row, whyNot } from '../../lib/people.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { blocked } from '../admin/parts.tsx'

const P = T.people
const SECONDS = 10

// `was`: the role to give back. `now`: the one they were left with, or null when they were taken out.
export type Undo = { id: string; who: string; slug: string; brain: string; was: string; now: string | null }

// Offered while it can be done: they are as that change left them, and the server would take the opposite one. One's own
// role is never offered: nobody raises it.
export function canUndo(u: Undo, managed: Managed, row: Row | undefined): boolean {
  if (!row) return u.now === null
  const now = row.brains.find((b) => b.slug === u.slug)?.role ?? null
  return !row.you && row.state === 'active' && now === u.now && whyNot(managed, row, u.slug, u.was) === null
}

export const undo = (u: Undo) =>
  u.now === null
    ? api.call('addMember', { path: { slug: u.slug }, body: { account: u.id, role: u.was } })
    : api.call('setMemberRole', { path: { slug: u.slug, account: u.id }, body: { role: u.was } })

export function undoneText(u: Undo): string {
  const said = P.undone(u.who, P.roles[u.was] ?? u.was, u.brain)
  const lost = u.was !== 'reader' && (u.now === null || u.now === 'reader')
  return lost ? `${said} ${P.undoneTrust}` : said
}

// The time stands still while the pointer is on it or the keyboard is in it.
export function UndoButton({
  by,
  busy,
  onUndo,
  onEnd,
}: {
  // The id of the text it undoes.
  by: string
  busy: boolean
  onUndo: () => void
  onEnd: () => void
}) {
  const at = useRef<HTMLSpanElement>(null)
  const end = useRef(onEnd)
  end.current = onEnd
  useEffect(() => {
    let left = SECONDS
    const t = setInterval(() => {
      const box = at.current
      if (box?.matches(':hover') || box?.contains(document.activeElement)) return
      left -= 1
      if (left <= 0) end.current()
    }, 1000)
    return () => clearInterval(t)
  }, [])
  return (
    <span ref={at}>
      <Button aria-describedby={by} pending={busy} blocked={blocked()} onClick={onUndo}>
        {P.undo}
      </Button>
    </span>
  )
}
