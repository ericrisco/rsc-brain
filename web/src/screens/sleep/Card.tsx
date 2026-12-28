// A Sleep in the log of the wiki (spec rsc-brain-sleep, «Deshacer»): its summary, its lines folded, and one way to undo it all.
// A cleanup of what is blocked too, with the permission of whom it was done (spec rsc-brain-cleanup-with-permission).
import type { ComponentChildren } from 'preact'
import { type SleepTold, textOf } from '../../lib/sleep.ts'
import { T } from '../../text.ts'
import { SleepBy, SleepSummary, SleepTags, SleepUndone } from './Last.tsx'
import { Permits, Protected } from './Permit.tsx'
import { UndoSleep } from './Undo.tsx'

export function SleepCard({
  slug,
  sleep,
  time,
  here,
  lines,
  onSaid,
  children,
}: {
  slug: string
  sleep: SleepTold
  time: string
  // How many of its changes are among the lines that are given.
  here: number
  // How many lines are given. A cleanup that only returned proposals has none.
  lines: number
  onSaid: (text: string) => void
  children: ComponentChildren
}) {
  const z = textOf(sleep)
  return (
    <li class={`log-sleep${sleep.kind === 'cleanup' ? ' log-cleanup' : ''}`} data-sleep={sleep.id}>
      <time class="log-time" dateTime={time}>
        {T.time(time)}
      </time>
      <div>
        <p class="list-title">
          {z.card} <SleepTags sleep={sleep} />
        </p>
        <p class="meta">
          <SleepBy sleep={sleep} />
        </p>
        <SleepSummary slug={slug} sleep={sleep} />
        <Permits slug={slug} sleep={sleep} />
        <Protected slug={slug} sleep={sleep} />
        <SleepUndone sleep={sleep} />
        {sleep.undoable || sleep.state === 'open' ? (
          <div class="actions">
            <UndoSleep slug={slug} sleep={sleep} onSaid={onSaid} />
          </div>
        ) : null}
        {lines > 0 ? (
          <details class="sleep-changes">
            <summary>{z.changes(sleep.changes)}</summary>
            {here < sleep.changes ? <p class="muted">{z.someHere(here, sleep.changes)}</p> : null}
            <ul class="log">{children}</ul>
          </details>
        ) : null}
      </div>
    </li>
  )
}
