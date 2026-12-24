// The suites that decide on proposals need any proposal to wait, a new page included, and only a protected page or a
// person's correction makes one wait. This goes between the server and the database and answers one question only, what
// makes a part wait (factsOf, src/domain/wiki/proposals.ts): that a person's correction points at every page it names.
// It counts for a direct write too: a test of one that must apply turns it off for a while (w.allWait).
// All the rest, the checks, the receipt, the mails and the decision, is the server's own. An edit written on an old
// revision still comes back.
import type { Db, Params, Pool, Row } from '../../src/db/db.ts'

export function allWaits<D extends Pool>(db: D, on: () => boolean): D {
  const over = <X extends Db>(d: X): X => {
    const query = async <T extends Row>(text: string, params: Params = []): Promise<T[]> => {
      const asks = on() && Boolean(new Error().stack?.includes('at factsOf '))
      const rows = await d.query<T>(text, params)
      if (!asks) return rows
      if (text.includes('AS corrected'))
        return (params[0] as string[]).map((id) => ({
          ...(rows.find((r) => r.id === id) ?? { id, protected: false }),
          corrected: true,
        })) as unknown as T[]
      // An address with no page yet names one too.
      if (text.includes('AS asked')) {
        const known = new Set(rows.map((r) => r.asked))
        const missing = (params[1] as string[]).filter((a) => !known.has(a))
        return [
          ...rows,
          ...missing.map((a) => ({
            asked: a,
            id: `none:${a}`,
            address: a,
            status: '',
            revision: 1,
            title: '',
          })),
        ] as unknown as T[]
      }
      return rows
    }
    return { ...d, query, tx: (fn: (x: Db) => Promise<unknown>) => d.tx((x) => fn(over(x))) } as X
  }
  // The same object, not a copy: what a test sets on its database (limitSearchFeatures) is kept by the object it is set on,
  // and a copy made the server search with extensions the test had turned off.
  return Object.assign(db, over({ ...db }))
}
