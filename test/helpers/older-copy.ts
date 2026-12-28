// Copies made by hand: from sections a test changed, and as an older release wrote them.
import { writeFile } from 'node:fs/promises'
import type { Db } from '../../src/db/db.ts'
import { encodeRow, type Header, sectionEnd, sectionHead, writeBackup } from '../../src/ops/backup/format.ts'
import { BACKUP_TABLES } from '../../src/ops/backup/tables.ts'
import { TEST_SECRET } from './world.ts'

export type Section = { table: string; columns: string[]; rows: Array<Array<string | null>> }

// A copy made by hand from sections (changed by a test), encrypted as rsc-brain encrypts them.
export async function craft(
  path: string,
  header: Header,
  sections: Section[],
  o: { key?: string; migrations?: string[]; release?: string; tables?: string[] } = {},
): Promise<void> {
  const chunks: Buffer[] = []
  async function* text() {
    for (const s of sections)
      yield Buffer.from(sectionHead(s.table, s.columns) + s.rows.map(encodeRow).join('') + sectionEnd)
  }
  await writeBackup(
    async (b) => void chunks.push(b),
    {
      release: o.release ?? header.release,
      migrations: o.migrations ?? header.migrations,
      createdAt: header.createdAt,
      installation: header.installation,
      reason: header.reason,
      tables: o.tables ?? header.tables,
      lastWriteAt: header.lastWriteAt,
    },
    text(),
    o.key ?? TEST_SECRET,
  )
  await writeFile(path, Buffer.concat(chunks))
}

// A copy of a database that is still at these migrations. It says which columns it holds of each table.
export async function olderCopy(
  db: Db,
  file: string,
  o: { release: string; migrations: string[]; installation: { id: number; name: string } },
): Promise<Map<string, string[]>> {
  // A copy as the older release wrote it: its tables, with every column they had then, also those there are no more.
  const sections: Section[] = []
  const counts: Array<Array<string | null>> = []
  for (const t of BACKUP_TABLES) {
    // A table made by a later migration (wiki_writers, v0.6) is not in a copy of the older release.
    if (!(await db.one<{ r: string | null }>('SELECT to_regclass($1)::text AS r', [t.name]))?.r) continue
    const cols = (
      await db.query<{ c: string }>(
        `SELECT attname AS c FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
           AND attgenerated = ''`,
        [t.name],
      )
    ).map((r) => r.c)
    const rows = await db.query<Record<string, string | null>>(
      `SELECT ${cols.map((c) => `"${c}"::text`).join(', ')} FROM "${t.name}"`,
    )
    sections.push({ table: t.name, columns: cols, rows: rows.map((r) => cols.map((c) => r[c] ?? null)) })
    counts.push([t.name, String(rows.length)])
  }
  const seqs = await db.query<{ n: string }>(
    "SELECT sequencename AS n FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1",
  )
  const seqRows: Array<Array<string | null>> = []
  for (const { n } of seqs) {
    const q = await db.one<{ v: string; c: boolean }>(
      `SELECT last_value::text AS v, is_called AS c FROM "${n}"`,
    )
    seqRows.push([n, String(q?.v), q?.c ? 't' : 'f'])
  }
  const header = {
    release: o.release,
    migrations: o.migrations,
    createdAt: '2026-10-01T00:00:00.000Z',
    installation: o.installation,
    reason: 'manual',
    tables: sections.map((x) => x.table),
    lastWriteAt: null,
  } as unknown as Header
  await craft(file, header, [
    { table: '_tables', columns: ['name', 'rows'], rows: counts },
    { table: '_sequences', columns: ['name', 'last_value', 'is_called'], rows: seqRows },
    ...sections,
  ])
  return new Map(sections.map((x) => [x.table, x.columns]))
}
