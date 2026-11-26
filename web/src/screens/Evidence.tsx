// How agents rated an entry or a page (spec learning-memory C2, CA-C19; usability T2, U-1). Who: anyone who can read
// the item; a curator sees every line and the counts, anyone else only what their own sessions said. Job: understand
// why an item has its numbers. Done when: the person has read the sentence that sums it up and, if they want, each line
// (when, which session or run, what happened, how much it weighed).
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { T } from '../text.ts'
import { SectionHead } from '../ui/Section.tsx'
import { ErrorState, Skeleton } from '../ui/states.tsx'
import { sessionHref } from './journal/common.tsx'

export type EvidenceLine = {
  fact: string
  side: 'for' | 'against'
  weight: string
  error: boolean
  at: string
  session: string
  note?: string
}
export type ItemEvidence = {
  counts: { for: string; against: string; againstError: string } | null
  facts: EvidenceLine[]
}

export const evidenceResource = (slug: string, id: string) =>
  resource<ItemEvidence>(`brain:${slug}:evidence:${id}`, () =>
    api.call<ItemEvidence>('itemEvidence', { path: { slug, id } }),
  )

// The lines summed up in plain words: how many sessions used it, left it unused (a use later in the same run takes
// that back) and flagged it misleading, and how many times agents repeated it.
export function summary(facts: EvidenceLine[]): {
  used: number
  unused: number
  misleading: number
  repeated: number
} {
  const n = (f: string) => facts.filter((x) => x.fact === f).length
  return {
    used: facts.filter((x) => (x.fact === 'used' || x.fact === 'useful') && Number(x.weight) > 0).length,
    unused: Math.max(0, n('unused') - n('unused_retracted')),
    misleading: n('misleading'),
    repeated: n('reinforced'),
  }
}

function sentence(s: ReturnType<typeof summary>): string {
  const e = T.evidence
  const parts = [e.usedIn(s.used), e.notUsedIn(s.unused), e.misled(s.misleading)]
  if (s.repeated) parts.push(e.repeated(s.repeated))
  return `${parts.join(', ')}.`
}

function Session({ slug, k }: { slug: string; k: string }) {
  const e = T.evidence
  if (k.startsWith('run:')) return <span class="mono">{e.run(k.split(':').slice(2).join(':'))}</span>
  return (
    <a class="mono" href={sessionHref(slug, k)}>
      {k}
    </a>
  )
}

export function EvidenceSection({ slug, id }: { slug: string; id: string }) {
  const e = T.evidence
  const r = evidenceResource(slug, id)
  const data = r.data.value
  return (
    <section class="evidence" id="evidence" aria-labelledby="evidence-title">
      <SectionHead id="evidence-title" title={e.title} />
      {!data ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
        ) : (
          <Skeleton rows={2} />
        )
      ) : (
        <>
          <p>{data.facts.length ? sentence(summary(data.facts)) : e.nothing}</p>
          {data.counts ? (
            <p class="muted small">
              {e.counts(data.counts.for, data.counts.against)} {e.startAt}
            </p>
          ) : (
            <p class="muted small">{e.yours}</p>
          )}
          {data.facts.length ? (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a table wider than a phone scrolls sideways inside its frame; the keyboard must be able to scroll it too
            <section class="table-scroll" tabIndex={0} aria-label={e.linesFrame}>
              <table class="data-table" aria-label={e.lines}>
                <thead>
                  <tr>
                    <th scope="col">{e.cols.when}</th>
                    <th scope="col">{e.cols.session}</th>
                    <th scope="col">{e.cols.what}</th>
                    <th scope="col" class="num">
                      {e.cols.weight}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.facts.map((x, i) => (
                    <tr key={`${x.at}-${i}`}>
                      <td>
                        <time dateTime={x.at}>{T.dateTime(x.at)}</time>
                      </td>
                      <td>
                        <Session slug={slug} k={x.session} />
                      </td>
                      <td>
                        {e.facts[x.fact] ?? x.fact}
                        {x.note ? <span class="muted">: {x.note}</span> : null}
                      </td>
                      <td class="num">
                        {x.side === 'for' ? '+' : '−'}
                        {x.weight}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
        </>
      )}
    </section>
  )
}
