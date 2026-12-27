// In the health of the wiki: what the last Sleep could not decide, for a person who curates the brain (spec rsc-brain-sleep,
// «What it must respect»). Nothing when it left nothing, or when it was undone.

import { useFresh } from '../../api/fresh.ts'
import { leftOf, undoneOf } from '../../lib/sleep.ts'
import { T } from '../../text.ts'
import { SectionHead } from '../../ui/Section.tsx'
import { lastSleepHref, sleepResource } from './data.ts'
import { SleepLeaves, SleepWaiting } from './Last.tsx'

export function SleepForYou({ slug }: { slug: string }) {
  const r = sleepResource(slug)
  useFresh(r)
  const last = r.data.value?.last
  if (!last || last.state !== 'closed' || undoneOf(last).how === 'all') return null
  if (leftOf(last.left).length === 0 && last.waiting.length === 0) return null
  const z = T.sleep
  return (
    <section class="card pad sleep-for-you" aria-labelledby="sleep-for-you">
      <SectionHead
        id="sleep-for-you"
        title={z.forYou}
        about={z.forYouAbout(T.date(last.endedAt ?? last.openedAt))}
      />
      <SleepLeaves sleep={last} id="sleep-for-you" />
      <SleepWaiting slug={slug} sleep={last} />
      <p>
        <a href={lastSleepHref(slug)}>{z.seeLast}</a>
      </p>
    </section>
  )
}
