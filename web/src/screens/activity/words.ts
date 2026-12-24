// The words of the drawing: who, where, and how much of each kind.
import { type Counts, type Doer, type Place, PULSE_KINDS, REST } from '../../lib/pulse.ts'
import { locale } from '../../locale.ts'
import { T } from '../../text.ts'

export function placeName(p: Pick<Place, 'kind' | 'area' | 'title' | 'areas'>): string {
  const t = T.activity.pulse
  if (p.kind === 'area') return p.title ?? p.area ?? ''
  return p.kind === 'rest' ? t.moreAreas(p.areas) : t.places[p.kind]
}

export const doerName = (d: Pick<Doer, 'key' | 'name' | 'keys'>): string =>
  d.key === REST ? T.activity.pulse.moreDoers(d.keys) : (d.name ?? T.activity.installation)

export const doerWhole = (d: Doer): string => [doerName(d), d.client].filter(Boolean).join(' · ')

// «41 reads, 12 searches»: only the kinds there are.
export const saidOf = (c: Counts): string =>
  PULSE_KINDS.filter((k) => c[k])
    .map((k) => T.activity.pulse.said[k](c[k]))
    .join(', ')

const lang = () => (locale.value === 'es' ? 'es-ES' : 'en-GB')
const two = (n: number) => String(n).padStart(2, '0')
export const clock = (at: number) => {
  const d = new Date(at)
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}
export const dayName = (at: number) =>
  new Date(at).toLocaleDateString(lang(), { weekday: 'long', day: 'numeric', month: 'long' })
export const shortDay = (at: number) =>
  new Date(at).toLocaleDateString(lang(), { weekday: 'short', day: 'numeric', month: 'short' })
// A stretch of the day, with its day when it is not the one of `now`.
export const stretch = (from: number, to: number, now: number) =>
  `${new Date(from).toDateString() === new Date(now).toDateString() ? '' : `${shortDay(from)}, `}${clock(from)}–${clock(to)}`
