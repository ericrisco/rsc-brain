// The living brain of the doors (spec rsc-login-3d): its shape reads as a brain, its waves run along real fibres
// and never all stop, it gets simpler when it is slow, the person's pause is kept, and only the email wakes it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { brotliCompressSync } from 'node:zlib'
import { hemisphere, lobeOf } from '../../scripts/brain/shape.ts'
import { moves, readPaused, SCENE_KEY, setPaused, wakes } from '../../web/src/lib/doorScene.ts'
import { Activity, envelope, MOST_RUNS, SPEED } from '../../web/src/scene/activity.ts'
import { decode, encode, PART, surface } from '../../web/src/scene/anatomy.ts'
import { palette, rgb } from '../../web/src/scene/colours.ts'
import { fibre, fibres, network, scatter, threads } from '../../web/src/scene/network.ts'
import { byProcessor, changes, density, Pace, TIERS } from '../../web/src/scene/pace.ts'
import { shade, tone } from '../../web/src/scene/shade.ts'
import { cubeSphere, triangles } from '../../web/src/scene/sphere.ts'
import { marks } from '../../web/src/scene/still.ts'
import { clearance, distance, matrices, yaw } from '../../web/src/scene/view.ts'

const file = readFileSync(new URL('../../web/src/scene/brain.bin', import.meta.url))
const brain = surface(decode(file))
const dots = scatter(brain, 6000)
const net = network({ ...dots, count: 3000 }, 80)

const box = (part: number) => {
  const lo = [1e9, 1e9, 1e9]
  const hi = [-1e9, -1e9, -1e9]
  for (let i = 0; i < brain.height.length; i++)
    if (brain.part[i] === part)
      for (let k = 0; k < 3; k++) {
        const v = brain.position[i * 3 + k] as number
        lo[k] = Math.min(lo[k] as number, v)
        hi[k] = Math.max(hi[k] as number, v)
      }
  return { lo, hi } as { lo: [number, number, number]; hi: [number, number, number] }
}

describe('the sphere under the hemispheres', () => {
  it('is closed: every edge belongs to two triangles, once in each direction, also with fewer triangles', () => {
    for (const index of [cubeSphere(8).index, triangles(8, 2)]) {
      const edges = new Set<string>()
      for (let t = 0; t < index.length; t += 3)
        for (let k = 0; k < 3; k++) {
          const e = `${index[t + k]}>${index[t + ((k + 1) % 3)]}`
          assert.ok(!edges.has(e), e)
          edges.add(e)
        }
      for (const e of edges) assert.ok(edges.has(e.split('>').reverse().join('>')), e)
    }
    assert.equal(cubeSphere(8).count, 6 * 8 * 8 + 2)
  })
})

describe('the shape', () => {
  it('has the proportions of a brain: longer than wide, wider than tall', () => {
    const c = box(PART.cortex)
    const [wide, tall, long] = [0, 1, 2].map((k) => (c.hi[k] as number) - (c.lo[k] as number)) as [
      number,
      number,
      number,
    ]
    assert.ok(long / wide > 1.15 && long / wide < 1.6, `length over width ${long / wide}`)
    assert.ok(long / tall > 1.4 && long / tall < 1.9, `length over height ${long / tall}`)
  })
  it('has its lobes where they go', () => {
    assert.equal(lobeOf([40, 30, 60]), 'frontal')
    assert.equal(lobeOf([40, 45, -30]), 'parietal')
    assert.equal(lobeOf([25, 5, -80]), 'occipital')
    assert.equal(lobeOf([55, -25, 10]), 'temporal')
    // The temporal lobe stands out under the frontal one, and there is nothing in front of it.
    assert.ok(hemisphere([48, -26, 30]) < 0)
    assert.ok(hemisphere([48, -34, 62]) > 0)
  })
  it('keeps the two hemispheres apart, by the great fissure', () => {
    for (let i = 0; i < brain.height.length; i++)
      if (brain.part[i] === PART.cortex) assert.ok(Math.abs(brain.position[i * 3] as number) >= 0.69)
  })
  it('has the cerebellum low at the back and the stem below everything', () => {
    const cortex = box(PART.cortex)
    const little = box(PART.cerebellum)
    const stem = box(PART.stem)
    assert.ok(little.hi[1] < 0 && little.lo[1] < cortex.lo[1] && little.hi[2] < -15)
    assert.ok(stem.lo[1] < little.lo[1])
  })
  it('is folded: deep furrows and broad crowns, more crown than furrow', () => {
    const h = decode(file).height
    const share = (f: (v: number) => boolean) => h.filter(f).length / h.length
    assert.ok(share((v) => v < 0.25) > 0.08)
    assert.ok(share((v) => v > 0.75) > share((v) => v < 0.25))
  })
  it('faces outwards: a normal points away from the middle of its part', () => {
    let out = 0
    let all = 0
    for (let i = 0; i < brain.height.length; i += 7) {
      if (brain.part[i] !== PART.cortex) continue
      const side = (brain.position[i * 3] as number) > 0 ? 30 : -30
      const d =
        ((brain.position[i * 3] as number) - side) * (brain.normal[i * 3] as number) +
        ((brain.position[i * 3 + 1] as number) - 8) * (brain.normal[i * 3 + 1] as number) +
        (brain.position[i * 3 + 2] as number) * (brain.normal[i * 3 + 2] as number)
      all++
      if (d > 0) out++
    }
    assert.ok(out / all > 0.93, `${out} of ${all}`)
  })
})

describe('the file of the folds', () => {
  it('is small, and comes back as it was written', () => {
    assert.ok(brotliCompressSync(file).length < 80_000)
    const small = {
      n: 2,
      radius: Float32Array.from({ length: 26 }, (_, i) => 0.4 + i * 0.03),
      height: Float32Array.from({ length: 26 }, (_, i) => i / 25),
      carve: Float32Array.from({ length: 26 }, (_, i) => 1 - i / 25),
    }
    const back = decode(encode(small))
    for (const k of ['radius', 'height', 'carve'] as const)
      small[k].forEach((v, i) => void assert.ok(Math.abs(v - (back[k][i] as number)) < 0.003))
  })
  it('refuses another file and a cut one', () => {
    assert.throws(() => decode(new Uint8Array(40)))
    assert.throws(() => decode(new Uint8Array(3)))
    assert.throws(() => decode(file.subarray(0, file.length - 1)))
  })
})

describe('the points, the threads and the fibres', () => {
  it('scatters the points on the surface, the same ones each time, on both sides', () => {
    const again = scatter(brain, 6000)
    assert.deepEqual(again.position, dots.position)
    let left = 0
    for (let i = 0; i < dots.count; i++) if ((dots.position[i * 3] as number) < 0) left++
    assert.ok(left > 2500 && left < 3500, `${left}`)
    assert.ok(dots.position.every(Number.isFinite))
  })
  it('joins near points only, each pair once', () => {
    const pairs = threads(dots, 3000, 3, 6)
    assert.ok(pairs.length > 2000)
    const seen = new Set<string>()
    for (let i = 0; i < pairs.length; i += 2) {
      const [a, b] = [pairs[i] as number, pairs[i + 1] as number]
      const d = Math.hypot(
        ...[0, 1, 2].map((k) => (dots.position[a * 3 + k] as number) - (dots.position[b * 3 + k] as number)),
      )
      assert.ok(d < 6)
      const key = [a, b].sort().join()
      assert.ok(!seen.has(key))
      seen.add(key)
    }
  })
  it('gives every hub a way out, and some fibres cross to the other side', () => {
    assert.ok(net.of.every((l) => l.length > 0))
    const x = (h: number) => net.hubs[h * 3] as number
    assert.ok(net.links.some((l) => x(l.a) * x(l.b) < 0))
    assert.ok(net.links.some((l) => l.length > 60))
  })
  it('draws a fibre from one hub to the other', () => {
    const l = net.links[0] as (typeof net.links)[number]
    const path = fibre(net, l, 10)
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs((path[k] as number) - (net.hubs[l.a * 3 + k] as number)) < 1e-4)
      assert.ok(Math.abs((path[30 + k] as number) - (net.hubs[l.b * 3 + k] as number)) < 1e-4)
    }
  })
})

describe('the lines of the fibres', () => {
  it('are whole pieces, every one knowing its fibre', () => {
    const f = fibres(net)
    assert.equal(f.line.length, f.along.length)
    assert.equal(f.line.length % (net.links.length * 6), 0)
    assert.ok(f.line.every(Number.isFinite))
    assert.equal(f.along[f.along.length - 2], net.links.length - 1)
  })
})

describe('the waves', () => {
  it('run along the fibres of the hub that lit, and light the other end on arrival, weaker', () => {
    const a = new Activity(net)
    a.light(5, 1, 1)
    assert.ok(a.runs.length > 0)
    for (const r of a.runs) {
      const l = net.links[r.link] as (typeof net.links)[number]
      assert.ok(net.of[5]?.includes(r.link))
      assert.deepEqual([r.from, r.to].sort(), [l.a, l.b].sort())
      assert.ok(Math.abs(r.end - r.start - Math.max(0.25, l.length / SPEED)) < 1e-6)
    }
    const first = [...a.runs].sort((p, q) => p.end - q.end)[0] as (typeof a.runs)[number]
    a.step(first.end - 0.01)
    assert.ok((a.lit[first.to] as number) < 0 || first.to === 5)
    a.step(first.end + 0.01)
    assert.ok(Math.abs((a.lit[first.to] as number) - first.end) < 0.001)
    assert.ok((a.power[first.to] as number) < 1)
  })
  it('a hub that has just been lit rests', () => {
    const a = new Activity(net)
    assert.equal(a.light(3, 1), true)
    assert.equal(a.light(3, 1.2), false)
    assert.equal(a.light(3, 4), true)
  })
  it('never all stop, and never grow without end, in ten minutes', () => {
    const a = new Activity(net)
    for (let t = 0; t < 600; t += 1 / 20) {
      a.step(t)
      assert.ok(a.runs.length > 0, `quiet at ${t}`)
      assert.ok(a.runs.length <= MOST_RUNS)
    }
  })
  it('tell the same story from the same seed', () => {
    const [a, b] = [new Activity(net, 9), new Activity(net, 9)]
    for (let t = 0; t < 20; t += 0.05) {
      a.step(t)
      b.step(t)
    }
    assert.deepEqual(a.runs, b.runs)
  })
  it('give the surface the brightest hubs, and a light that comes fast and goes slowly', () => {
    const a = new Activity(net)
    a.light(1, 0, 1)
    a.light(2, 0, 0.5)
    const b = a.brightest(0.3, 10)
    assert.deepEqual(
      b.slice(0, 2).map((x) => x.hub),
      [1, 2],
    )
    assert.equal(a.brightest(0.3, 1).length, 1)
    assert.equal(envelope(-1), 0)
    assert.ok(envelope(0.14) > 0.99 && envelope(1) > 0.3 && envelope(8) < 0.01)
  })
})

describe('when it is slow', () => {
  const feed = (p: Pace, ms: number, n: number) => {
    let changed = 0
    for (let i = 0; i < n; i++) if (p.took(ms)) changed++
    return changed
  }
  // A made-up machine: its screen (or its browser) shows a picture at most `hz` times a second, and drawing takes
  // what it takes for each step of quality. A picture is shown at the first turn after it is ready.
  const live = (p: Pace, seconds: number, hz: number, cost: (tier: number) => number) => {
    const turn = 1000 / hz
    const seen = new Set([p.tier])
    for (let t = 0; t < seconds * 1000; ) {
      const wait = Math.max(cost(p.tier), TIERS[p.tier]?.every ?? 0)
      const took = Math.max(1, Math.ceil(wait / turn - 1e-6)) * turn
      p.took(took)
      seen.add(p.tier)
      t += took
    }
    return seen
  }
  it('stays whole at 60 and at 120 pictures a second', () => {
    for (const hz of [60, 120]) {
      const p = new Pace()
      assert.deepEqual([...live(p, 60, hz, () => 3)], [0])
    }
  })
  it('a browser held at 30 a second is not a slow card: after a try it goes back to the whole, and stays', () => {
    const p = new Pace()
    live(p, 12, 30, () => 3)
    assert.equal(p.tier, 0)
    assert.deepEqual([...live(p, 600, 30, () => 3)], [0])
    // Let go of the cap (the charger is plugged in): still whole; and held again, still whole.
    assert.deepEqual([...live(p, 60, 60, () => 3)], [0])
    assert.deepEqual([...live(p, 60, 30, () => 3)], [0])
  })
  it('a truly slow card gets simpler until it keeps up, and stays there', () => {
    const p = new Pace()
    live(p, 30, 60, (t) => [70, 40, 14, 5][t] as number)
    assert.equal(p.tier, 2)
    assert.deepEqual([...live(p, 120, 60, (t) => [70, 40, 14, 5][t] as number)], [2])
  })
  it('a slow card whose first step does not show yet (it waits for the screen) still finds its place', () => {
    // 30 ms and 20 ms are both shown every 33 ms at 60 Hz.
    const p = new Pace()
    live(p, 30, 60, (t) => [30, 20, 9, 4][t] as number)
    assert.equal(p.tier, 2)
  })
  it('nothing holds a browser at 15 a second: a card that slow goes all the way down, on any screen', () => {
    for (const hz of [60, 75, 120, 144]) {
      const p = new Pace()
      const cost = (t: number) => [62, 58, 54, 15][t] as number
      live(p, 30, hz, cost)
      assert.equal(p.tier, TIERS.length - 1, `${hz} Hz`)
      assert.deepEqual([...live(p, 120, hz, cost)], [TIERS.length - 1], `${hz} Hz`)
    }
  })
  it('a card that becomes slow under a cap is seen all the same', () => {
    const p = new Pace()
    live(p, 20, 30, () => 3)
    assert.equal(p.tier, 0)
    live(p, 40, 30, (t) => [80, 50, 12, 5][t] as number)
    assert.equal(p.tier, 2)
  })
  it('sees at once a machine that cannot: simplest in a few pictures, and stopped if that crawls too', () => {
    const p = new Pace()
    feed(p, 700, 8)
    assert.equal(p.tier, TIERS.length - 1)
    assert.equal(p.stopped, false)
    feed(p, 700, 4)
    assert.equal(p.stopped, true)
  })
  it('does not take a tab that was away, or a hiccup, for a slow machine', () => {
    const p = new Pace()
    for (let i = 0; i < 40; i++) {
      feed(p, 5000, 1)
      feed(p, 16.7, 60)
    }
    assert.equal(p.tier, 0)
  })
  it('knows a processor that passes for a graphics card by its name', () => {
    for (const name of [
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)',
      'llvmpipe (LLVM 15.0.7, 256 bits)',
      'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)',
      'Apple Software Renderer',
    ])
      assert.equal(byProcessor(name), true, name)
    for (const name of [
      'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)',
      'Mali-G78',
      '',
    ])
      assert.equal(byProcessor(name), false, name)
  })
  it('each step draws less', () => {
    for (let i = 1; i < TIERS.length; i++) {
      const [a, b] = [TIERS[i - 1], TIERS[i]] as [(typeof TIERS)[number], (typeof TIERS)[number]]
      assert.ok(b.pixels < a.pixels && b.density < a.density && b.dots < a.dots)
    }
  })
  it('the density never goes over two, nor the picture over its most pixels', () => {
    const t = TIERS[0] as (typeof TIERS)[number]
    assert.equal(density(t, 3, 400, 400), 2)
    assert.equal(density(t, 1, 400, 400), 1)
    const k = density(t, 2, 1960, 1300)
    assert.ok(1960 * 1300 * k * k <= t.pixels * 1.001)
  })
})

describe('what is seen', () => {
  it('always a side of the brain, never its front or its back alone', () => {
    for (let t = 0; t < 130; t++) assert.ok(Math.abs(yaw(t, t % 2 ? 1 : -1) - Math.PI / 2) < 1.05)
  })
  it('leaves the bar over it free (a long name crosses the whole of it) in every shape of the picture', () => {
    for (const [w, h, bar] of [
      [1960, 1300, 68],
      [1000, 900, 68],
      [1300, 700, 68],
      [860, 520, 68],
      [444, 390, 52],
      [820, 270, 52],
      [390, 253, 52],
      [320, 170, 52],
    ] as const)
      for (const m of marks(dots, w, h, clearance(h))) assert.ok(m.y >= bar, `${w}x${h}: ${m.y}`)
  })
  it('the whole brain fits the picture, in any shape of it', () => {
    for (const [w, h] of [
      [1960, 1300],
      [864, 900],
      [390, 253],
      [320, 192],
      [720, 135],
    ] as const) {
      const all = marks(dots, w, h, clearance(h))
      assert.ok(all.length > 1000)
      for (const m of all) {
        assert.ok(m.x >= 0 && m.x <= w && m.y <= h, `${w}x${h}: ${m.x},${m.y}`)
      }
    }
    // Also at both ends of its turn, where it is seen longest and shortest.
    for (const t of [0, 16, 32, 48])
      for (const m of marks(dots, 864, 900, 0, t)) assert.ok(m.x > 8 && m.x < 856, `${t}: ${m.x}`)
    assert.ok(distance(0.5) > distance(2))
    assert.ok(matrices(1, 0, { x: 0, y: 0 }).view.every(Number.isFinite))
  })
})

describe('the picture painted without a graphics card', () => {
  const p = palette('dark', (n) => ({ '--ground': '#0a0b0c', '--accent': '#5fb3c7' })[n] ?? '#ffffff')
  it('is a body in the middle with nothing round it, furrows darker than crowns', () => {
    const [w, h] = [216, 225]
    const c = shade(brain, w, h, p)
    const filled = (x: number, y: number) => (c[(y * w + x) * 4 + 3] as number) > 200
    assert.ok(filled(w / 2, h * 0.4))
    for (const [x, y] of [
      [0, 0],
      [w - 1, 0],
      [0, h - 1],
      [w - 1, h - 1],
    ] as const)
      assert.ok(!filled(x, y))
    let n = 0
    for (let i = 3; i < c.length; i += 4) if ((c[i] as number) > 200) n++
    assert.ok(n / (w * h) > 0.3 && n / (w * h) < 0.7, `${n / (w * h)}`)
    assert.ok(tone(p, 0, 1, 1)[2] < tone(p, 1, 1, 1)[2])
  })
})

describe('the colours', () => {
  it('are the tokens of the mode in use, also as the built sheet shortens them', () => {
    assert.deepEqual(rgb('#ffffff'), [1, 1, 1])
    assert.deepEqual(rgb(' #fff '), [1, 1, 1])
    const p = palette('dark', (n) => (n === '--accent' ? '#5fb3c7' : '#000'))
    assert.equal(p.look, 'dark')
    assert.deepEqual(p.accent, rgb('#5fb3c7'))
    assert.equal(palette(undefined, () => '#000').look, 'light')
    // More contrast is drawn as line on ground, on a light one and on a dark one.
    for (const mode of ['contrast', 'contrast-dark'])
      assert.equal(palette(mode, () => '#000').look, 'contrast')
  })
})

describe('what is painted already', () => {
  it('is not painted again for the same size and mode; a change is, once', () => {
    const fresh = changes()
    const at = { width: 800, height: 600, device: 2, theme: 'dark' }
    assert.equal(fresh(at), true)
    assert.equal(fresh({ ...at }), false)
    for (const change of [{ width: 801 }, { height: 601 }, { device: 1 }, { theme: 'light' }]) {
      assert.equal(fresh({ ...at, ...change }), true)
      assert.equal(fresh({ ...at, ...change }), false)
      assert.equal(fresh(at), true)
    }
  })
  it('a place that is not on the page (a short window) is nothing to paint', () => {
    const fresh = changes()
    assert.equal(fresh({ width: 0, height: 0, device: 1, theme: 'dark' }), false)
  })
})

describe('the pause and what wakes it', () => {
  const store = (value: string | null = null) => {
    const kept = new Map<string, string>(value === null ? [] : [[SCENE_KEY, value]])
    return {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
    }
  }
  it('is remembered in this browser, and a blocked storage breaks nothing', () => {
    const s = store()
    assert.equal(readPaused(s), false)
    setPaused(true, s)
    assert.equal(readPaused(s), true)
    setPaused(false, s)
    assert.equal(readPaused(s), false)
    assert.equal(readPaused(store('whatever')), false)
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    assert.equal(readPaused(blocked), false)
    setPaused(false, blocked)
  })
  it('less motion always wins', () => {
    assert.equal(moves(false, false), true)
    assert.equal(moves(true, false), false)
    assert.equal(moves(false, true), false)
  })
  it('only the email wakes the scene: never a password, not even shown as text, nor a code', () => {
    assert.equal(wakes({ type: 'email' }), true)
    for (const type of ['password', 'text', 'search', 'number']) assert.equal(wakes({ type }), false)
    assert.equal(wakes({ type: 'email', readOnly: true }), false)
    assert.equal(wakes(null), false)
  })
})
