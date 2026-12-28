// Spec v0.6 «Búsqueda»: pgvector is optional, and search says whether it is there. Whatever else a database has
// (pg_search, which rsc-brain used up to 0.17.0) changes nothing: migrating makes nothing for it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { searchFeatures } from '../../src/db/extensions.ts'
import { migrate } from '../../src/db/migrate.ts'
import { freshDatabase, skipPg, type TestDb } from '../helpers/pg.ts'

describe('optional search extensions', { skip: skipPg }, () => {
  let t: TestDb
  before(async () => {
    t = await freshDatabase()
    await migrate(t.db)
  })
  after(async () => t.drop())

  it('says what search can use', async () => {
    const has = await t.db.one("SELECT 1 AS there FROM pg_extension WHERE extname = 'vector'")
    assert.deepEqual(await searchFeatures(t.db), { vector: Boolean(has) })
  })

  it('makes no index for pg_search, installed or not', async () => {
    const made = await t.db.query("SELECT indexname FROM pg_indexes WHERE indexdef LIKE '%USING bm25%'")
    assert.deepEqual(made, [])
  })

  it('a moment without an answer is not kept: asked again, it says what there is', async () => {
    // A database with pgvector, which now and then cannot answer.
    let free = false
    const db = {
      query: () => (free ? Promise.resolve([{ extname: 'vector' }]) : Promise.reject(new Error('busy'))),
    } as unknown as TestDb['db']
    assert.deepEqual(await searchFeatures(db), { vector: false })
    free = true
    assert.deepEqual(await searchFeatures(db), { vector: true })
    // What was found is kept.
    free = false
    assert.deepEqual(await searchFeatures(db), { vector: true })
  })
})
