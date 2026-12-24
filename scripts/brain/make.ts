// The two things the doors show of the brain, made from its shape: build.ts writes them, a test compares them.
import { decode, encode, surface } from '../../web/src/scene/anatomy.ts'
import { scatter } from '../../web/src/scene/network.ts'
import { stillSvg } from '../../web/src/scene/still.ts'
import { linePath, outlines } from './lines.ts'
import { cortex } from './shape.ts'

export const shape = (): Uint8Array => encode(cortex(96))

export function drawing(bytes: Uint8Array): string {
  const body = surface(decode(bytes))
  return stillSvg(scatter(body, 7000), 1000, 900, linePath(outlines(body, 1000, 900)))
}
