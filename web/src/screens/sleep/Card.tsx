// A Sleep in the log of the wiki (spec rsc-brain-sleep, «Deshacer»): its summary, its lines folded, and one way to undo it all.
import type { ComponentChildren } from 'preact'
import type { SleepTold } from '../../lib/sleep.ts'
import { T } from '../../text.ts'
import { SleepBy, SleepSummary, SleepTags, SleepUndone } from './Last.tsx'
import { UndoSleep } from './Undo.tsx'

const z = T.sleep

export function SleepCard({
  slug,
  sleep,
  time,
  here,
  onSaid,
  children,
}: {
  slug: string
  sleep: SleepTold
  time: string
  // How many of its changes are among the lines that are given.
  here: number
  onSaid: (text: string) => void
  children: ComponentChildren
}) {
  return (
    <li class="log-sleep" data-sleep={sleep.id}>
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
        <SleepUndone sleep={sleep} />
        {sleep.undoable || sleep.state === 'open' ? (
          <div class="actions">
            <UndoSleep slug={slug} sleep={sleep} onSaid={onSaid} />
          </div>
        ) : null}
        <details class="sleep-changes">
          <summary>{z.changes(sleep.changes)}</summary>
          {here < sleep.changes ? <p class="muted">{z.someHere(here, sleep.changes)}</p> : null}
          <ul class="log">{children}</ul>
        </details>
      </div>
    </li>
  )
}
