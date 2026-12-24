// The brain of the doors ships as two written files. The drawing goes as it is into the pages where a person gives
// permissions, so both must be what scripts/brain writes, and nothing else.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { it } from 'node:test'
import { drawing, shape } from '../../scripts/brain/make.ts'
import { DOOR_PICTURE } from '../../src/http/routes/oauth-picture.ts'

const bytes = readFileSync(new URL('../../web/src/scene/brain.bin', import.meta.url))

it('the shape of the brain is the one its script makes', () => {
  assert.ok(Buffer.from(shape()).equals(bytes))
})

it('the still drawing is the one made from that shape', () => {
  assert.ok(drawing(bytes) === DOOR_PICTURE)
})
