// An import reads a file nobody checked before (review of v0.10.0, closing security pass): what it does with it in one go
// grows with the file, never with its square, or a small zip stops the server for everyone. Told by growth and not by
// the clock: eight times the rows may cost three times what eight times costs, which a square (sixty-four) never fits in.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { addressFixes } from '../../src/ops/import/faithful.ts'
import { undosWithTheirProposal } from '../../src/ops/import/undos.ts'

type Json = Record<string, unknown>
type Rows = Record<string, Json[]>
const N = 1000
const TIMES = 8

const grows = (make: (n: number) => Rows, run: (r: Rows) => unknown = undosWithTheirProposal) => {
  const cost = (n: number) => {
    const rows = make(n)
    let best = Number.POSITIVE_INFINITY
    for (let i = 0; i < 3; i++) {
      const { user } = process.cpuUsage()
      run(rows)
      best = Math.min(best, process.cpuUsage({ user, system: 0 }).user)
    }
    return best
  }
  cost(N)
  const [one, many] = [cost(N), cost(N * TIMES)]
  // Too quick to tell is no square either: at this size a square takes a third of a second and more.
  assert.ok(many < Math.max(one, 5000) * TIMES * 3, `${N}: ${one} µs, ${N * TIMES}: ${many} µs`)
}
const each = (n: number, f: (i: number) => Json) => Array.from({ length: n }, (_, i) => f(i + 1))
const AT = '2026-10-29T10:00:00.000Z'
const when = (i: number) => new Date(Date.parse(AT) + i * 1000).toISOString()

describe('reading an export grows with it, never with its square', () => {
  it('one page with every revision purged, at once, in order and backwards', () => {
    for (const purged of [() => AT, (i: number) => when(i), (i: number) => when(1e6 - i)])
      for (const created of [undefined, AT, '2027-01-01T00:00:00.000Z'])
        grows((n) => ({
          page_revisions: each(n, (i) => ({
            page_id: 'a',
            revision: i,
            purged_at: purged(i),
            created_at: created,
          })),
          wiki_log: [],
        }))
  })

  it('a page of undos that say the same, some of them without a proposal', () => {
    for (const body of [() => 'Same', (i: number) => `Text ${i % 7}`])
      for (const purged of [null, AT])
        grows((n) => ({
          page_revisions: each(n, (i) => ({
            page_id: 'a',
            revision: i,
            address: 'a',
            kind: 'undo',
            body: body(i),
            author: 'p1',
            created_at: when(i),
            purged_at: purged,
            proposal_id: i % 2 ? `prp_${i % 5}` : null,
          })),
          wiki_log: each(n, (i) => ({
            kind: 'undo',
            at: when(i),
            actor: 'p1',
            pages: ['a'],
            summary: `${'Undone: '.repeat(i % 3)}About it`,
            proposal_id: i % 2 ? `prp_${i % 5}` : null,
          })),
        }))
  })

  it('undos and lines of the log all at the same moment, and lines that name many pages', () => {
    grows((n) => ({
      page_revisions: each(n, (i) => ({
        page_id: `pg_${i}`,
        revision: 2,
        address: `a/${i}`,
        kind: 'undo',
        author: 'p1',
        created_at: AT,
      })),
      wiki_log: each(n, (i) => ({
        kind: 'undo',
        at: AT,
        actor: 'p1',
        pages: [`a/${i}`],
        summary: 'Undone: X',
      })),
    }))
    grows((n) => ({
      page_revisions: each(4 * n, (i) => ({
        page_id: `pg_${i}`,
        revision: 2,
        address: `a/${i}`,
        kind: 'undo',
        author: 'p1',
        created_at: AT,
      })),
      wiki_log: [
        {
          kind: 'undo',
          at: AT,
          actor: 'p1',
          pages: each(4 * n, (i) => ({ i })).map((x) => `a/${x.i}`),
          summary: 'Undone: X',
        },
      ],
    }))
  })

  it('one line as long as the pages it names are many, in what it says, when and by whom', () => {
    for (const long of ['summary', 'at', 'actor'])
      grows((n) => {
        const said = { summary: 'Undone: X', at: AT, actor: 'p1', [long]: `Undone: ${'x'.repeat(n * 10)}` }
        return {
          page_revisions: each(n * 2, (i) => ({
            page_id: `pg_${Math.ceil(i / 2)}`,
            revision: 2 - (i % 2),
            address: `a/${i}`,
            kind: 'undo',
            author: 'p1',
            created_at: AT,
            proposal_id: i % 4 ? null : 'prp_1',
          })),
          wiki_log: [{ ...said, kind: 'undo', pages: Array.from({ length: n * 2 }, (_, i) => `a/${i + 1}`) }],
        }
      })
  })

  it('addresses that all become the same one', () => {
    grows(
      (n) => ({
        pages: each(n, (i) => ({
          address: `Page${' '.repeat(1 + (i % 50))}${'!'.repeat(1 + Math.floor(i / 50))}`,
        })),
      }),
      (rows) => addressFixes({ people: [], rows }),
    )
  })

  it('a page with more revisions than a call takes arguments', () => {
    const page_revisions = each(200_000, (i) => ({
      page_id: 'a',
      revision: i,
      created_at: AT,
      purged_at: i === 200_000 ? '2027-01-01T00:00:00.000Z' : null,
    }))
    const out = undosWithTheirProposal({ page_revisions, wiki_log: [] }).page_revisions ?? []
    assert.equal(out.at(-1)?.restores, 199_999)
  })
})
