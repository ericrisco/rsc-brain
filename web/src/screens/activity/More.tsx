// Everyone, or every area, of the day or the stretch on screen (spec activity-live): what has no room in the drawing is
// looked for by its name and chosen here. The people are all in the sums; the areas may be thousands (a wiki of laws has
// one for each), so those are asked of the server as the person writes.
import { useEffect, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import { sum } from '../../lib/charts.ts'
import { type Cut, holds, instantOf, REST, ribbonsOf, type View } from '../../lib/pulse.ts'
import { formatNumber } from '../../locale.ts'
import { T } from '../../text.ts'
import { Dialog } from '../../ui/Dialog.tsx'
import { ErrorState, Skeleton } from '../../ui/states.tsx'
import { doerWhole, placeName } from './words.ts'

type Side = 'who' | 'where'
type Found = { total: number; items: { area: string; title: string | null; times: number }[] }
type Row = { key: string; name: string; n: number | null }
const WRITING_MS = 200

export function More({
  slug,
  side,
  v,
  cut,
  choose,
  onClose,
}: {
  slug: string
  side: Side | null
  v: View
  cut: Cut
  choose: (c: { who?: string; area?: string }) => void
  onClose: () => void
}) {
  const t = T.activity.pulse
  return (
    <Dialog open={side !== null} title={side === 'who' ? t.everyone : t.everyArea} onClose={onClose}>
      {side ? (
        <Choose
          slug={slug}
          side={side}
          v={v}
          cut={cut}
          choose={(key) => {
            onClose()
            choose(side === 'who' ? { who: key } : { area: key })
          }}
        />
      ) : null}
    </Dialog>
  )
}

function Choose({
  slug,
  side,
  v,
  cut,
  choose,
}: {
  slug: string
  side: Side
  v: View
  cut: Cut
  choose: (key: string) => void
}) {
  const t = T.activity.pulse
  const [words, setWords] = useState('')
  const areas = side === 'where'
  // As the day was when it was opened: a list that moves under the finger is chosen from by mistake.
  const [then] = useState(() => ({ v, ribbons: ribbonsOf(v, cut) }))
  const [found, setFound] = useState<Found | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (!areas) return
    let gone = false
    const timer = setTimeout(
      () => {
        const q = words.trim()
        api
          .call<Found>('pulseAreas', {
            path: { slug },
            query: {
              since: instantOf(then.v, cut.from ?? 0),
              until: instantOf(then.v, cut.to ?? then.v.quarters),
              ...(q ? { q } : {}),
            },
          })
          .then(
            (r) => {
              if (gone) return
              setError(null)
              setFound(r)
            },
            (e: ApiError) => {
              if (!gone) setError(e)
            },
          )
      },
      found ? WRITING_MS : 0,
    )
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [words, again])

  const n = (k: 'who' | 'where', key: string) =>
    sum(
      then.ribbons.filter((r) => r[k] === key),
      (r) => r.n,
    )
  // The areas are counted whole by the server: with a kind or someone chosen, that is not their number here.
  const whole = !cut.who && !cut.kind && !cut.client
  const here = (
    areas
      ? then.v.places.filter((p) => p.kind !== 'area' && p.kind !== 'rest').map((p) => [p.key, placeName(p)])
      : then.v.doers.filter((d) => d.key !== REST).map((d) => [d.key, doerWhole(d)])
  )
    .map(([key, name]): Row => ({ key: key as string, name: name as string, n: n(side, key as string) }))
    .filter((r) => r.n !== 0 && holds(r.name, words))
  const rows: Row[] = [
    ...here,
    ...(found?.items ?? []).map((a) => ({ key: a.area, name: a.title ?? a.area, n: whole ? a.times : null })),
  ]
  if (!areas || whole) rows.sort((a, b) => (b.n ?? 0) - (a.n ?? 0))
  const left = areas ? (found ? found.total - found.items.length : 0) : 0
  const most = areas ? 0 : (then.v.doers.find((d) => d.key === REST)?.keys ?? 0)
  return (
    <>
      <div class="field">
        <label for="act-find">{areas ? t.findArea : t.findWho}</label>
        <input
          id="act-find"
          type="search"
          autocomplete="off"
          autofocus
          value={words}
          onInput={(e) => setWords(e.currentTarget.value)}
        />
      </div>
      {error ? (
        <ErrorState error={error} onRetry={() => setAgain(again + 1)} focus={false} />
      ) : areas && !found ? (
        <Skeleton rows={4} />
      ) : rows.length === 0 ? (
        <p class="muted">{t.noneLike}</p>
      ) : (
        <ul class="act-found">
          {rows.map((r) => (
            <li key={r.key}>
              <button type="button" class="act-pick" onClick={() => choose(r.key)}>
                <span class="name">{r.name}</span>
                {r.n === null ? null : <span class="n">{formatNumber(r.n)}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {left > 0 ? <p class="muted">{t.areasLeft(left)}</p> : null}
      {most > 0 ? <p class="muted">{t.doersLeft(most)}</p> : null}
    </>
  )
}
