// How often the portraits of the first screen are painted (spec home-brains), with a clock of our own: half the pictures
// while they only turn, all of them while someone looks; less where frames come late, and back once they are on time.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { due, FIRST_WAIT, LONGEST_WAIT, next, type Pace, START } from '../../web/src/lib/pace.ts'

// `ms` of frames, one every `each`.
const run = (p: Pace, each: number, ms: number): Pace => {
  let at = p
  const end = p.before + ms
  while (at.before + each <= end) at = next(at, at.before + each)
  return at
}
// How many pictures are painted in a second of frames at `hz`.
const pictures = (hz: number, level: Pace['level'], lively: boolean) => {
  let last = 0
  let n = 0
  for (let i = 1; i <= hz; i++) {
    const now = (i * 1000) / hz
    if (!due(last, now, level, lively)) continue
    last = now
    n++
  }
  return n
}

describe('the pace of the portraits', () => {
  it('30 pictures a second while they turn, 60 while someone looks, on any screen; fewer when eased', () => {
    for (const hz of [60, 120]) {
      assert.equal(pictures(hz, 0, false), 30, `${hz}`)
      assert.equal(pictures(hz, 0, true), 60, `${hz}`)
      assert.equal(pictures(hz, 1, false), 20, `${hz}`)
      assert.equal(pictures(hz, 1, true), 30, `${hz}`)
    }
  })

  it('frames on time change nothing; a single late one, or a rest, neither', () => {
    let p = run(START, 16.7, 10_000)
    assert.equal(p.level, 0)
    p = next(p, p.before + 150)
    p = run(p, 16.7, 1000)
    p = next(p, p.before + 60_000)
    assert.equal(p.level, 0)
    assert.equal(run(p, 16.7, 1000).level, 0)
  })

  it('frames that keep coming late ease it, one step and then the other', () => {
    let p = START
    const seen = new Set<number>()
    for (let i = 0; i < 300; i++) {
      p = next(p, p.before + 50)
      seen.add(p.level)
    }
    assert.deepEqual([...seen], [0, 1, 2])
  })

  it('once they come on time again it recovers, a step at a time, and not at once', () => {
    let p = run(START, 50, 10_000)
    assert.equal(p.level, 2)
    p = run(p, 16.7, FIRST_WAIT / 2)
    assert.equal(p.level, 2)
    p = run(p, 16.7, FIRST_WAIT)
    assert.equal(p.level, 1)
    p = run(p, 16.7, FIRST_WAIT * 1.5)
    assert.equal(p.level, 0)
  })

  it('where recovering brings the late frames back, it waits longer each time, up to a limit', () => {
    // A computer that copes only when eased.
    let p = START
    const ups: number[] = []
    let clock = 0
    while (clock < 30 * 60_000) {
      const each = p.level === 0 ? 40 : 16.7
      const q = next(p, p.before + each)
      clock += each
      if (q.level < p.level) ups.push(clock)
      p = q
    }
    const waits = ups.slice(1).map((t, i) => t - (ups[i] as number))
    assert.ok(waits.length > 4 && waits.length < 30, String(waits.length))
    assert.ok((waits[1] as number) > (waits[0] as number) * 1.5, String(waits))
    assert.ok(Math.max(...waits) < LONGEST_WAIT + 5000, String(waits))
  })

  it('late again long after recovering, it waits as the first time', () => {
    let p = run(START, 50, 10_000)
    p = run(p, 16.7, 60_000)
    assert.equal(p.level, 0)
    p = run(p, 50, 10_000)
    assert.equal(p.level, 2)
    assert.equal(p.wait, FIRST_WAIT)
  })
})
