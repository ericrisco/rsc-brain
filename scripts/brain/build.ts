// Writes what the doors show of the brain, from its shape (shape.ts): web/src/scene/brain.bin, the folds the web's
// scene reads, and src/http/routes/oauth-picture.ts, the still drawing of the pages the server draws without
// scripts. Run by hand after changing the shape or the scene's points: node scripts/brain/build.ts
import { writeFileSync } from 'node:fs'
import { brotliCompressSync } from 'node:zlib'
import { drawing, shape } from './make.ts'

const root = new URL('../../', import.meta.url)
const bytes = shape()
writeFileSync(new URL('web/src/scene/brain.bin', root), bytes)
const svg = drawing(bytes)
writeFileSync(
  new URL('src/http/routes/oauth-picture.ts', root),
  `// Written by scripts/brain/build.ts: the brain of the doors as a drawing, for the pages without scripts.\nexport const DOOR_PICTURE =\n  '${svg}'\n`,
)
const size = (b: Uint8Array | string) => `${b.length} bytes, ${brotliCompressSync(b).length} compressed`
process.stdout.write(`brain.bin: ${size(bytes)}\ndrawing: ${size(svg)}\n`)
