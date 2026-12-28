// How the person likes the graph, kept in this browser: in three dimensions (the default) or flat, and whether the
// cloud turns by itself.
import { signal } from '@preact/signals'

export type Depth = '3d' | 'flat'

const DEPTH = 'rscb.graphDepth'
const SPIN = 'rscb.graphSpin'

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // A blocked storage only means the choice is not remembered.
  }
}

export const graphDepth = signal<Depth>(read(DEPTH) === 'flat' ? 'flat' : '3d')
export const graphSpin = signal<boolean>(read(SPIN) !== 'off')

export function setGraphDepth(d: Depth): void {
  graphDepth.value = d
  write(DEPTH, d)
}
export function setGraphSpin(on: boolean): void {
  graphSpin.value = on
  write(SPIN, on ? 'on' : 'off')
}
