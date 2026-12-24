// What the scene draws on this machine: everything to begin with, and less each time it goes slow. It never
// goes back up on its own, so it does not flicker between two looks. Pure.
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
  constructor(tier = 0) {
    this.tier = tier
  }
  // The time since the last picture. True when the scene has just been made simpler, or stopped.
  took(ms: number): boolean {
    if (this.stopped) return false
    const last = this.tier >= TIERS.length - 1
    this.#crawls = ms > (last ? CRAWL_LAST : CRAWL) ? this.#crawls + 1 : 0
    if (this.#crawls >= IN_A_ROW) {
      if (last) this.stopped = true
      return this.#simpler(2)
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
    return mean > SLOW ? this.#simpler(1) : false
  }
  #simpler(steps: number): true {
    this.tier = Math.min(TIERS.length - 1, this.tier + steps)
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
