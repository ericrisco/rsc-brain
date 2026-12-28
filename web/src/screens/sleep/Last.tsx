// What a Sleep did (spec rsc-brain-sleep, S15): who did it and when, its summary, what it changed and which part of that was
// undone, and what it leaves for a person. In Memory use, and in its card in the log of the wiki.
import { leftOf, type SleepTold, startOf, stays, textOf, undoneOf } from '../../lib/sleep.ts'
import { T } from '../../text.ts'
import { sessionHref } from '../journal/common.tsx'
import { pageHref } from '../wiki/common.tsx'

const z = T.sleep
const at = (s: SleepTold) => s.endedAt ?? s.openedAt

// How it ended, and whether it was undone since.
export function SleepTags({ sleep }: { sleep: SleepTold }) {
  const { how } = undoneOf(sleep)
  return (
    <>
      {sleep.state === 'open' ? (
        <span class="tag live">{z.tag.running}</span>
      ) : sleep.state === 'left' ? (
        <span class="tag warn">{z.half}</span>
      ) : null}
      {how === 'none' ? null : (
        <span class="tag">
          {sleep.kind === 'cleanup'
            ? T.cleanup.undoneTag(how === 'all')
            : how === 'all'
              ? T.review.states.undone
              : T.review.states.partly_undone}
        </span>
      )}
    </>
  )
}

export const SleepBy = ({ sleep }: { sleep: SleepTold }) => (
  <>
    {sleep.state === 'open'
      ? textOf(sleep).doing(sleep.by.name, sleep.key, T.dateTime(sleep.openedAt))
      : z.doneBy(sleep.by.name, sleep.key, T.dateTime(at(sleep)))}
  </>
)

export function SleepSummary({ slug, sleep }: { slug: string; sleep: SleepTold }) {
  const z = textOf(sleep)
  if (sleep.state === 'open') return <p>{z.runningUntil(T.dateTime(sleep.until))}</p>
  if (sleep.state === 'left') return <p>{stays(sleep) && sleep.undoable ? z.halfLead : z.halfOver}</p>
  if (!sleep.summary) return null
  const { text, cut } = startOf(sleep.summary)
  return (
    <p class="sleep-text">
      {text}
      {cut ? (
        <>
          {' '}
          <a href={sessionHref(slug, sleep.session)}>{z.whole}</a>
        </>
      ) : null}
    </p>
  )
}

export function SleepUndone({ sleep }: { sleep: SleepTold }) {
  const z = textOf(sleep)
  const { how, pages } = undoneOf(sleep)
  if (how === 'none') return null
  const who =
    sleep.undoneBy && sleep.undoneAt ? ([sleep.undoneBy.name, T.dateTime(sleep.undoneAt)] as const) : null
  return (
    <p>
      {how === 'all' && who ? (
        z.undoneAll(...who)
      ) : (
        <>
          {who ? `${z.undoneBy(...who)} ` : null}
          {[
            sleep.changedPages.length && (pages || sleep.kind !== 'cleanup')
              ? z.undoneSome(pages, sleep.changedPages.length)
              : null,
            sleep.separated ? z.doneApart(sleep.separated) : null,
          ]
            .filter(Boolean)
            .join(' ')}
        </>
      )}
    </p>
  )
}

// The pages it changed, folded: up to twenty.
export function SleepPages({ slug, sleep }: { slug: string; sleep: SleepTold }) {
  const together = sleep.joined - sleep.separated
  if (sleep.changedPages.length === 0 && sleep.joined === 0) return <p>{z.nothingChanged}</p>
  return (
    <>
      {sleep.changedPages.length ? (
        <details class="sleep-pages">
          <summary>{z.pages(sleep.changedPages.length)}</summary>
          <ul class="plain">
            {sleep.changedPages.map((p) => (
              <li key={p.address}>
                <a href={pageHref(slug, p.address)}>{p.title}</a>{' '}
                {p.undone ? <span class="tag">{z.pageUndone}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {together > 0 ? <p>{z.joined(together)}</p> : null}
    </>
  )
}

export function SleepLeaves({ sleep, id }: { sleep: SleepTold; id?: string }) {
  const things = leftOf(sleep.left)
  if (things.length === 0) return null
  return (
    <ul class="sleep-leaves" aria-labelledby={id}>
      {things.map((x, i) => (
        <li key={`${i} ${x}`}>{x}</li>
      ))}
    </ul>
  )
}

export function SleepWaiting({ slug, sleep }: { slug: string; sleep: SleepTold }) {
  if (sleep.waiting.length === 0) return null
  return (
    <p>
      {z.waiting(sleep.waiting.length)}.{' '}
      <a href={`/b/${encodeURIComponent(slug)}/proposals`}>{z.seeWaiting}</a>
    </p>
  )
}
