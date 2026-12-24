// How often the portraits of the first screen are painted (spec home-brains), free of the DOM and of the clock. While
// they only turn, half the frames are enough; while one opens, moves or is pointed at, it takes them all. Where frames
// keep coming late (a computer with no graphics card, or a busy one) it eases off, first with fewer pictures and then
// with fewer pixels, so that the page still answers and scrolls; when they are on time again it goes back.
export type Pace = {
  // 0: as it should be; 1: fewer pictures; 2: also fewer pixels.
  level: 0 | 1 | 2
  // The usual time between frames of late, and when the last one was.
  gap: number
  before: number
  // For how long they have been on time, and how long they must be before it goes back a step.
  calm: number
  wait: number
  // Since it last went back a step.
  since: number
}
export const FIRST_WAIT = 4000
export const LONGEST_WAIT = 120_000
export const START: Pace = {
  level: 0,
  gap: 16,
  before: 0,
  calm: 0,
  wait: FIRST_WAIT,
  since: Number.POSITIVE_INFINITY,
}
const LATE_MS = 23
const ON_TIME_MS = 19
// Late again this soon after going back, it was too soon: the next time it waits twice as long.
const SOON_MS = 10_000

export function next(p: Pace, now: number): Pace {
  const took = now - p.before
  // After a rest, or in a tab out of sight, a gap says nothing.
  if (took >= 200) return { ...p, before: now }
  const gap = p.gap + (took - p.gap) * 0.03
  const since = p.since + took
  if (gap > LATE_MS) {
    if (p.level === 2) return { ...p, gap, before: now, calm: 0, since }
    const wait = since < SOON_MS ? Math.min(LONGEST_WAIT, p.wait * 2) : p.level === 0 ? FIRST_WAIT : p.wait
    return { level: p.level === 0 ? 1 : 2, gap: 16, before: now, calm: 0, wait, since }
  }
  const calm = gap < ON_TIME_MS ? p.calm + took : 0
  if (p.level > 0 && calm >= p.wait)
    return { level: p.level === 2 ? 1 : 0, gap, before: now, calm: 0, wait: p.wait, since: 0 }
  return { ...p, gap, before: now, calm, since }
}

// Whether it is time for another picture. A frame never comes at its exact time: a little early is on time.
export function due(last: number, now: number, level: Pace['level'], lively: boolean): boolean {
  const each = level === 0 ? (lively ? 60 : 30) : lively ? 30 : 20
  return now - last >= 1000 / each - 4
}
