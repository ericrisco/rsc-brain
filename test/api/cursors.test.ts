// A cursor is what the list before gave, unchanged: any other is refused, on every route that takes one, and none makes
// the server fail (security review of 0.12.0, S2).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Spec = {
  paths: Record<string, { get?: { parameters?: { name?: string; in?: string; $ref?: string }[] } }>
  components?: { parameters?: Record<string, { name?: string }> }
}

describe('the cursor of a list', { skip: skipPg }, () => {
  let w: World
  let web: string
  before(async () => {
    w = await world()
    const ada = await w.person('Ada', { isAdmin: true })
    web = await w.web(ada.id)
    await w.call(ada.key, 'POST', '/v1/brains', { slug: 'cu', purpose: 'Cursors.' })
  })
  after(async () => w.close())

  it('no route fails for a cursor it did not give', async () => {
    const spec = (await w.callWeb(web, 'GET', '/v1/openapi.json')).body as unknown as Spec
    const routes = Object.entries(spec.paths).flatMap(([path, ops]) => {
      const names = (ops.get?.parameters ?? []).map(
        (p) => p.name ?? spec.components?.parameters?.[p.$ref?.split('/').at(-1) ?? '']?.name,
      )
      return names.includes('cursor') ? [path.replace('{slug}', 'cu')] : []
    })
    assert.ok(routes.length >= 8, routes.join())
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url')
    const at = '2026-01-01T00:00:00.000Z'
    const cursors = [
      b64('\0'),
      b64('notes/a\0b'),
      b64('a\nb'),
      b64(JSON.stringify({ at, id: '\0' })),
      b64(JSON.stringify({ at, id: 'ent_a\0' })),
      b64(JSON.stringify({ at: '0000-01-01T00:00:00.000Z', id: 'ent_a' })),
      b64(JSON.stringify({ at: '2026-02-31T00:00:00.000Z', id: 'ent_a' })),
      b64(JSON.stringify({ at: '2026-01-01T24:00:00.000Z', id: 'ent_a' })),
      b64(JSON.stringify({ at, id: 'x'.repeat(5000) })),
      '\0',
    ]
    const wrong: string[] = []
    for (const path of routes)
      for (const c of cursors) {
        const r = await w.callWeb(web, 'GET', `${path}?cursor=${encodeURIComponent(c)}`)
        if (r.status !== 400 && r.status !== 422)
          wrong.push(`${path} ${JSON.stringify(c)}: ${r.status} ${r.text}`)
      }
    assert.deepEqual(wrong, [])
  })
})
