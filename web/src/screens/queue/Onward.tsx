// A proposal opened from the list of what waits in all the brains (spec rsc-brain-one-queue, C3 and C4): the way back to
// that list as it was, and on to the next one without going back. What comes next is asked again after each decision, of
// anyone: it is always something that waits at that moment.
import { useEffect } from 'preact/hooks'
import { forget } from '../../api/resource.ts'
import { inSight } from '../../lib/invisible.ts'
import { type QueueFilter, queuedHref, queueHref } from '../../lib/queue.ts'
import { T } from '../../text.ts'
import { nextKey, nextResource } from './data.ts'

// `skip`: this one still waits, and the person may leave it for later. `mine`: they may decide it; when they no longer may,
// what comes next is the only thing to do here, and with nothing next, the way back is.
export function QueueBar({
  id,
  f,
  skip,
  mine = true,
}: {
  id: string
  f: QueueFilter
  skip: boolean
  mine?: boolean
}) {
  useEffect(() => () => forget(nextKey(id, f)), [id])
  const r = nextResource(id, f)
  const page = r.data.value
  const next = page?.items[0]
  const w = T.queue
  const goBack = skip && !mine && !next && (page || r.error.value) ? 'next' : undefined
  return (
    <nav class="queue-bar" aria-label={w.title}>
      <a href={queueHref(f)} data-shortcut={goBack} aria-keyshortcuts={goBack && 'n'}>
        {w.back}
      </a>
      {page && skip && page.total > 0 ? <span class="meta">{w.left(page.total)}</span> : null}
      {skip && next ? (
        <a href={queuedHref(next, f)} data-shortcut="next" aria-keyshortcuts="n">
          {mine ? w.skip : w.next}
        </a>
      ) : null}
    </nav>
  )
}

// Once this one waits no more: the next, by its name and its brain, or that there is none left.
export function Onward({ id, f }: { id: string; f: QueueFilter }) {
  const r = nextResource(id, f)
  const next = r.data.value?.items[0]
  const w = T.queue
  if (!r.data.value && !r.error.value) return <p class="onward-what">{w.looking}</p>
  return (
    <div class="onward">
      <p>
        <a
          class="button primary"
          href={next ? queuedHref(next, f) : queueHref(f)}
          data-shortcut="next"
          aria-keyshortcuts="n"
        >
          {next ? w.next : w.finish}
        </a>
      </p>
      {next ? (
        <p class="onward-what">
          <bdi>{inSight(next.title)}</bdi> · <bdi>{inSight(next.brain.name)}</bdi>
        </p>
      ) : r.data.value ? (
        <p class="onward-what">{f.brain || f.reason ? w.lastOfFilter : w.last}</p>
      ) : null}
    </div>
  )
}
