// A world whose database the real v0.9.0 made (test/fixtures/v0.9.0-undos.make.ts), updated to this version.
import { readFile } from 'node:fs/promises'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS } from '../../src/db/migrate.ts'
import { type World, world } from './world.ts'

const MADE = new URL('../fixtures/v0.9.0-undos.sql', import.meta.url)

export const updatedFromV09 = (): Promise<World> =>
  world({
    from: async (db) => {
      const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
      const until = [...files, ...STEPS.map((s) => s.id)].filter((id) => id < '0037').sort()
      await migrate(db, MIGRATIONS_DIR, { until })
      const rows = await readFile(MADE, 'utf8')
      // The rows of a copy point at each other in every order.
      await db.tx(async (tx) => {
        await tx.query("SET LOCAL session_replication_role = 'replica'")
        await tx.query('TRUNCATE meaning_settings')
        await tx.query(rows)
      })
    },
  })
