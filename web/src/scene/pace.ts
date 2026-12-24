// What the scene draws on this machine: everything to begin with, and less when that is too much for it. It goes
// back up only once, when drawing less turns out to change nothing: then it was not the drawing, but a browser that
// shows fewer pictures on purpose (saving power). Pure.
export type Tier = {
  // The most device pixels a CSS pixel gets, and the most the whole picture has.
  density: number
  pixels: number
  // Samples per pixel at the edges, blurred copies of the glow, the share of points drawn.
  samples: number
  blooms: number
  dots: number
  coarse: boolean
  // The least time between two pictures, in ms: a slow machine draws fewer, and the form stays quick.
  every: number
}
export const TIERS: readonly Tier[] = [
  { density: 2, pixels: 4_200_000, samples: 4, blooms: 4, dots: 1, coarse: false, every: 0 },
  { density: 1.5, pixels: 2_200_000, samples: 4, blooms: 4, dots: 0.75, coarse: false, every: 0 },
  { density: 1, pixels: 1_100_000, samples: 2, blooms: 3, dots: 0.5, coarse: true, every: 0 },
  { density: 0.75, pixels: 420_000, samples: 0, blooms: 2, dots: 0.35, coarse: true, every: 80 },
]

// Some browsers give WebGL drawn by the processor without saying it is slow: its name tells.
export const byProcessor = (renderer: string) =>
  /swiftshader|llvmpipe|softpipe|basic render|software/i.test(renderer)

const SLOW = 26
// The simplest look draws few pictures by itself, so it is only for a machine well under this.
const SLOW_FOR_LAST = 45
// How much shorter a picture must take for a step to have helped, and how much longer than the cap is slow again.
const HELPED = 0.85
const OVER_CAP = 1.4
// Browsers hold themselves at 30 pictures a second (33 ms), never at far fewer: slower than this is the machine.
const CAP_MOST = 45
const FRAMES = 36
const SETTLE = 8
// A picture that takes this long is a machine that cannot (at the simplest, which waits on purpose, longer), and
// so many of them in a row are enough to know.
const CRAWL = 90
const CRAWL_LAST = 220
const IN_A_ROW = 4

export class Pace {
  tier: number
  // Even the simplest crawls: better one still picture than a form that answers late.
  stopped = false
  #sum = 0
  #seen = 0
  #skip = SETTLE
  #crawls = 0
  #limit = SLOW
  // The steps being tried: where from, and what a picture took there.
  #trial: { from: number; mean: number } | null = null
  constructor(tier = 0) {
    this.tier = tier
  }
  // The time since the last picture. True when what is drawn has just changed, or stopped.
  took(ms: number): boolean {
    if (this.stopped) return false
    const last = this.tier >= TIERS.length - 1
    this.#crawls = ms > (last ? CRAWL_LAST : CRAWL) ? this.#crawls + 1 : 0
    if (this.#crawls >= IN_A_ROW) {
      if (last) this.stopped = true
      this.#trial = null
      return this.#go(this.tier + 2)
    }
    // One long wait is a tab that was away, not a slow picture.
    if (last || this.#crawls > 0) return false
    if (this.#skip > 0) {
      this.#skip--
      return false
    }
    this.#sum += ms
    this.#seen++
    if (this.#seen < FRAMES) return false
    const mean = this.#sum / this.#seen
    this.#sum = 0
    this.#seen = 0
    return this.#judge(mean)
  }
  #judge(mean: number): boolean {
    // The last step that can be compared: the simplest waits on purpose.
    const end = TIERS.length - 2
    const trial = this.#trial
    if (trial && mean > trial.mean * HELPED) {
      // One step may not show (a screen shows at its own beat); two that change nothing are a cap.
      if (this.tier - trial.from < 2 && this.tier < end) return this.#go(this.tier + 1)
      this.#trial = null
      if (mean > CAP_MOST) return this.#go(this.tier + 1)
      this.#limit = trial.mean * OVER_CAP
      return this.#go(trial.from)
    }
    this.#trial = null
    if (this.tier >= end) return mean > Math.max(this.#limit, SLOW_FOR_LAST) ? this.#go(this.tier + 1) : false
    if (mean <= this.#limit) return false
    this.#trial = { from: this.tier, mean }
    return this.#go(this.tier + 1)
  }
  #go(tier: number): true {
    this.tier = Math.min(TIERS.length - 1, tier)
    this.#sum = 0
    this.#seen = 0
    this.#crawls = 0
    this.#skip = SETTLE
    return true
  }
}

// How many device pixels a CSS pixel gets, for a picture of this size.
export function density(tier: Tier, device: number, width: number, height: number): number {
  const most = Math.sqrt(tier.pixels / Math.max(1, width * height))
  return Math.max(0.5, Math.min(device || 1, tier.density, most))
}

// Tells whether what a picture depends on has changed since the last time it was asked.
export type Seen = { width: number; height: number; device: number; theme: string | undefined }
export function changes(): (now: Seen) => boolean {
  let last = ''
  return (now) => {
    const key = `${now.width}x${now.height}@${now.device} ${now.theme}`
    // A place that is not shown has no size: there is nothing to paint.
    if (now.width < 1 || now.height < 1 || key === last) return false
    last = key
    return true
  }
}
