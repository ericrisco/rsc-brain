// The brain made ready in a worker of its own: the surface, its points and fibres, and the picture painted without
// a graphics card. It is a second or two of work on a slow machine, and the form must answer a key all the while.
import { decode, type Surface, surface } from './anatomy.ts'
import type { Palette } from './colours.ts'
import { type Dots, type Fibres, fibres, type Network, network, scatter, threads } from './network.ts'
import { shade } from './shade.ts'
import { type Mark, marks } from './still.ts'

export type Brain = { body: Surface; dots: Dots; net: Network; pairs: Uint32Array; fibres: Fibres }
export type Painting = { pixels: Uint8ClampedArray<ArrayBuffer>; marks: Mark[] }
export type Ask =
  | { id: number; ask: 'brain'; bytes: ArrayBuffer }
  | { id: number; ask: 'still'; width: number; height: number; colours: Palette; clear: number }
export type Answer =
  | { id: number; ok: true; value: Brain | Painting }
  | { id: number; ok: false; why: string }

const DOTS = 32_000
const HUBS = 120

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Ask>) => void) | null
  postMessage(m: Answer, transfer?: Transferable[]): void
}

let brain: Brain | null = null

function make(bytes: ArrayBuffer): Brain {
  const body = surface(decode(new Uint8Array(bytes)))
  const dots = scatter(body, DOTS)
  const net = network({ ...dots, count: 6000 }, HUBS)
  return { body, dots, net, pairs: threads(dots, 9000, 3, 6), fibres: fibres(net) }
}

scope.onmessage = ({ data: q }) => {
  try {
    if (q.ask === 'brain') {
      brain = make(q.bytes)
      scope.postMessage({ id: q.id, ok: true, value: brain })
      return
    }
    if (!brain) throw new Error('the brain is not ready')
    const value: Painting = {
      pixels: shade(brain.body, q.width, q.height, q.colours, q.clear),
      marks: marks(brain.dots, q.width, q.height, q.clear),
    }
    scope.postMessage({ id: q.id, ok: true, value }, [value.pixels.buffer])
  } catch (e) {
    scope.postMessage({ id: q.id, ok: false, why: String(e) })
  }
}
