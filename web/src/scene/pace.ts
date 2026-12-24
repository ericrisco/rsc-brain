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

const SLOW = 26
const FRAMES = 36
const SETTLE = 8

export class Pace {
  tier: number
  #sum = 0
  #seen = 0
  #skip = SETTLE
  constructor(tier = 0) {
    this.tier = tier
  }
  // The time since the last picture. True when the scene has just been made simpler.
  took(ms: number): boolean {
    // A long pause is a tab that was away or a machine that slept, not a slow picture.
    if (ms > 1000 || this.tier >= TIERS.length - 1) return false
    if (this.#skip > 0) {
      this.#skip--
      return false
    }
    this.#sum += ms
    this.#seen++
    // Very slow is told at once: a few pictures are enough.
    const enough = this.#seen >= FRAMES || (this.#seen >= 6 && this.#sum / this.#seen > 90)
    if (!enough) return false
    const mean = this.#sum / this.#seen
    this.#sum = 0
    this.#seen = 0
    if (mean <= SLOW) return false
    this.tier += mean > 90 && this.tier < TIERS.length - 2 ? 2 : 1
    this.#skip = SETTLE
    return true
  }
}

// How many device pixels a CSS pixel gets, for a picture of this size.
export function density(tier: Tier, device: number, width: number, height: number): number {
  const most = Math.sqrt(tier.pixels / Math.max(1, width * height))
  return Math.max(0.5, Math.min(device || 1, tier.density, most))
}
