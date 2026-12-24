// The activations: a hub lights, sends what it has down some of its fibres, and each arrival lights the next
// hub a little less, until the wave dies. When all is quiet another one starts, so there is always one on its
// way. Pure: the time comes from outside, and the same seed tells the same story.
import type { Network } from './network.ts'
import { type Random, seeded } from './random.ts'

// Millimetres a second along a fibre, how much of the wave each stop keeps, and what is too weak to go on.
export const SPEED = 46
const KEEP = 0.74
const FAINT = 0.2
// A hub that has just been lit rests before it can be lit again.
const REST = 1.5
export const MOST_RUNS = 42

export type Run = {
  link: number
  from: number
  to: number
  start: number
  end: number
  power: number
  tint: number
}

export class Activity {
  readonly net: Network
  // When each hub was last lit, how strongly, and in which of the two colours.
  readonly lit: Float32Array
  readonly power: Float32Array
  readonly tint: Float32Array
  runs: Run[] = []
  // Goes up each time a run starts: what draws them knows when to look again.
  version = 0
  #random: Random
  #next = 0

  constructor(net: Network, seed = 3) {
    this.net = net
    const n = net.of.length
    this.lit = new Float32Array(n).fill(-100)
    this.power = new Float32Array(n)
    this.tint = new Float32Array(n)
    this.#random = seeded(seed)
  }

  // Lights a hub and starts what leaves it. False when it is resting.
  light(hub: number, now: number, power = 1, tint = 0, from = -1): boolean {
    if (hub < 0 || hub >= this.lit.length || now - (this.lit[hub] as number) < REST) return false
    this.lit[hub] = now
    this.power[hub] = power
    this.tint[hub] = tint
    this.version++
    if (power * KEEP < FAINT) return true
    const ways = (this.net.of[hub] as number[]).filter(
      (l) => l !== from && !this.runs.some((r) => r.link === l),
    )
    const wanted = Math.min(ways.length, power > 0.8 ? 4 : power > 0.45 ? 2 : 1)
    for (let i = 0; i < wanted && this.runs.length < MOST_RUNS; i++) {
      const [link] = ways.splice(Math.floor(this.#random() * ways.length), 1) as [number]
      const l = this.net.links[link] as Network['links'][number]
      this.runs.push({
        link,
        from: hub,
        to: l.a === hub ? l.b : l.a,
        start: now,
        end: now + Math.max(0.25, l.length / SPEED),
        power: power * KEEP,
        tint,
      })
    }
    return true
  }

  // A new wave from a hub taken by chance (one that is not resting, if there is any).
  spark(now: number, power = 1): number {
    for (let i = 0; i < 8; i++) {
      const hub = Math.floor(this.#random() * this.lit.length)
      if (this.light(hub, now, power, this.#random() < 0.2 ? 1 : 0)) return hub
    }
    return -1
  }

  step(now: number): void {
    const there = this.runs.filter((r) => r.end <= now).sort((a, b) => a.end - b.end)
    if (there.length) {
      this.runs = this.runs.filter((r) => r.end > now)
      for (const r of there) this.light(r.to, Math.min(now, r.end), r.power, r.tint, r.link)
    }
    if (now >= this.#next || !this.runs.length) {
      this.spark(now)
      this.#next = now + 1.3 + this.#random() * 1.7
    }
  }

  // The brightest hubs now, the strongest first: what lights the surface.
  brightest(now: number, most: number): { hub: number; glow: number; age: number }[] {
    const out: { hub: number; glow: number; age: number }[] = []
    for (let hub = 0; hub < this.lit.length; hub++) {
      const age = now - (this.lit[hub] as number)
      const glow = (this.power[hub] as number) * envelope(age)
      if (glow > 0.01) out.push({ hub, glow, age })
    }
    return out.sort((a, b) => b.glow - a.glow).slice(0, most)
  }
}

// How a light comes and goes: up at once, down slowly.
export function envelope(age: number): number {
  if (age < 0) return 0
  const up = Math.min(1, age / 0.14)
  return up * Math.exp(-Math.max(0, age - 0.14) / 0.95)
}
