// Writes what the doors show of the brain, from its shape (shape.ts): web/src/scene/brain.bin, the folds the web's
// scene reads, and src/http/routes/oauth-picture.ts, the still drawing of the pages the server draws without
// scripts. Run by hand after changing the shape or the scene's points: node scripts/brain/build.ts
import { writeFileSync } from 'node:fs'
import { brotliCompressSync } from 'node:zlib'
import { decode, encode, surface } from '../../web/src/scene/anatomy.ts'
import { scatter } from '../../web/src/scene/network.ts'
import { stillSvg } from '../../web/src/scene/still.ts'
import { linePath, outlines } from './lines.ts'
import { cortex } from './shape.ts'

const root = new URL('../../', import.meta.url)
const bytes = encode(cortex(96))
writeFileSync(new URL('web/src/scene/brain.bin', root), bytes)
const body = surface(decode(bytes))
const svg = stillSvg(scatter(body, 7000), 1000, 900, linePath(outlines(body, 1000, 900)))
writeFileSync(
  new URL('src/http/routes/oauth-picture.ts', root),
  `// Written by scripts/brain/build.ts: the brain of the doors as a drawing, for the pages without scripts.\nexport const DOOR_PICTURE =\n  '${svg}'\n`,
)
const size = (b: Uint8Array | string) => `${b.length} bytes, ${brotliCompressSync(b).length} compressed`
process.stdout.write(`brain.bin: ${size(bytes)}\ndrawing: ${size(svg)}\n`)
