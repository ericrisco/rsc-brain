// Sleep in Memory use (spec rsc-brain-sleep, S10, S13, S15). Who: the curators of a brain. Job: know whether the memory needs to
// be tidied and ask an agent for it; stop one that goes wrong; see what the last one did, undo it, and see to what it left. Done when: the instruction is
// copied, or what the last one left was read. It asks for its own answer, so nothing else of the screen waits for it.
import { useEffect, useRef, useState } from 'preact/hooks'
import { useFresh } from '../../api/fresh.ts'
import {
  askSleep,
  leftOf,
  reasonsOf,
  type SleepStatus,
  type SleepTold,
  stateOf,
  textOf,
} from '../../lib/sleep.ts'
import { online } from '../../session.ts'
import { T } from '../../text.ts'
import { CopyButton } from '../../ui/CopyButton.tsx'
import { Guard } from '../../ui/Guard.tsx'
import { SectionHead } from '../../ui/Section.tsx'
import { viewState } from '../../ui/state.ts'
import { ErrorState, Skeleton } from '../../ui/states.tsx'
import { logHref } from '../wiki/common.tsx'
import { sleepResource, sleepSettingsHref, useArrival } from './data.ts'
import {
  SleepBy,
  SleepLeaves,
  SleepPages,
  SleepSummary,
  SleepTags,
  SleepUndone,
  SleepWaiting,
} from './Last.tsx'
import { Permits, Protected } from './Permit.tsx'
import { UndoSleep } from './Undo.tsx'

const z = T.sleep

export function SleepPanel({ slug, archived }: { slug: string; archived: boolean }) {
  const r = sleepResource(slug)
  useFresh(r)
  const data = r.data.value
  useArrival('sleep', data !== undefined)
  const [said, setSaid] = useState<{ text: string } | null>(null)
  const status = useRef<HTMLParagraphElement>(null)
  // The button that was pressed may be gone: the keyboard goes to what was done.
  useEffect(() => {
    if (said) status.current?.focus()
  }, [said])
  const state = viewState({ loading: r.loading.value, data, error: r.error.value, online: online.value })
  return (
    <section class="card pad memory-section sleep" id="sleep" tabIndex={-1} aria-labelledby="sleep-head">
      <SectionHead
        id="sleep-head"
        title={z.title}
        about={z.about}
        meta={
          data && !archived ? (
            <span class={TAG[stateOf(data)]}>
              {data.running?.kind === 'cleanup' ? T.cleanup.underWay : z.tag[stateOf(data)]}
            </span>
          ) : null
        }
      />
      <p>{z.what}</p>
      <p class="said ok" role="status" tabIndex={-1} ref={status}>
        {said?.text}
      </p>
      {data ? (
        <>
          <Now slug={slug} data={data} archived={archived} onSaid={(text) => setSaid({ text })} />
          <Last slug={slug} sleep={data.last ?? null} onSaid={(text) => setSaid({ text })} />
        </>
      ) : state === 'loading' || !r.error.value ? (
        <Skeleton rows={2} />
      ) : (
        <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
      )}
    </section>
  )
}

const TAG = { running: 'tag live', off: 'tag', due: 'tag warn', resting: 'tag ok' }

function Now({
  slug,
  data,
  archived,
  onSaid,
}: {
  slug: string
  data: SleepStatus
  archived: boolean
  onSaid: (text: string) => void
}) {
  const state = stateOf(data)
  const { running, keeper } = data
  const soon = data.nextFrom && Date.parse(data.nextFrom) > Date.now() ? data.nextFrom : null
  if (archived) return <p>{z.archived}</p>
  return (
    <div class="sleep-now">
      {running ? (
        <p>
          {textOf(running).running(running.by.name, running.key, T.dateTime(running.since))}{' '}
          {textOf(running).runningUntil(T.dateTime(running.until))}
          {running.kind === 'cleanup' ? ` ${T.cleanup.noSleep}` : null}
        </p>
      ) : state === 'off' ? (
        <p>
          {z.off} <a href={sleepSettingsHref(slug)}>{z.toSettings}</a>
        </p>
      ) : state === 'due' ? (
        <>
          <p>{z.due(T.dateTime(data.since ?? ''))}</p>
          <ul class="sleep-why">
            {reasonsOf(data).map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>{soon ? z.notBefore(T.dateTime(soon)) : z.resting}</p>
      )}
      {keeper && data.enabled ? (
        keeper.late && data.since ? (
          <div class="alert warn" role="note">
            <span class="kind">{T.kind.warning}</span>
            <span>
              {z.keeperLate(keeper.by.name, T.dateTime(data.since))}{' '}
              <a href={sleepSettingsHref(slug)}>{z.keeperChange}</a>
            </span>
          </div>
        ) : (
          <p class="muted">
            {z.keeper(keeper.by.name, T.date(keeper.since))}{' '}
            <a href={sleepSettingsHref(slug)}>{z.keeperChange}</a>
          </p>
        )
      ) : null}
      {running ? (
        data.current ? (
          <>
            <Permits slug={slug} sleep={data.current} />
            <div class="actions">
              <UndoSleep slug={slug} sleep={data.current} onSaid={onSaid} />
            </div>
          </>
        ) : null
      ) : (
        <div class="actions sleep-ask">
          <CopyButton
            {...(state === 'due' || !data.last ? { kind: 'primary' as const } : {})}
            text={askSleep(slug)}
            label={z.ask}
          />
          <span class="muted">{z.askHow}</span>
        </div>
      )}
    </div>
  )
}

function Last({
  slug,
  sleep,
  onSaid,
}: {
  slug: string
  sleep: SleepTold | null
  onSaid: (text: string) => void
}) {
  return (
    <div class="sleep-last">
      <h3 id="sleep-last">{z.last}</h3>
      {sleep ? (
        <>
          <p class="meta">
            <SleepBy sleep={sleep} /> <SleepTags sleep={sleep} />
          </p>
          <SleepSummary slug={slug} sleep={sleep} />
          <SleepPages slug={slug} sleep={sleep} />
          <Guard instead={<p class="muted">{T.wiki.notShown}</p>}>
            <Permits slug={slug} sleep={sleep} />
            <Protected slug={slug} sleep={sleep} />
          </Guard>
          <SleepUndone sleep={sleep} />
          {leftOf(sleep.left).length || sleep.waiting.length ? (
            <div class="sleep-left">
              <h4 id="sleep-leaves">{z.leaves}</h4>
              <SleepLeaves sleep={sleep} id="sleep-leaves" />
              <SleepWaiting slug={slug} sleep={sleep} />
            </div>
          ) : null}
          {sleep.undoable || sleep.changes ? (
            <div class="actions">
              {sleep.undoable ? <UndoSleep slug={slug} sleep={sleep} onSaid={onSaid} /> : null}
              {sleep.changes ? <a href={logHref(slug)}>{z.seeLog}</a> : null}
            </div>
          ) : null}
        </>
      ) : (
        <p class="muted">{z.never}</p>
      )}
    </div>
  )
}
