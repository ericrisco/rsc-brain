// What an invitation gives is given on someone's word, and stands only while they could still give it. This is the one
// place that knows who gave each thing and whether they still can: whatever opens, accepts, sends again, merges, carries,
// takes over or trims an invitation asks here, and writes back what it answers.
//
// The rules:
// - each thing (a brain at a role, administering, creating brains) has one giver: the last who gave it, at that role or a
//   higher one. Holding the invitation is not giving what is in it: a service that takes one over gives only its own part;
// - an administrator gives anything while they are one; a curator, the brains they curate; a service that may invite, the
//   brains it made and is in, and never a right;
// - what is lost is lost for good: it leaves the invitation for `left_out` the first time anyone looks after it fell, and
//   only being given again brings it back. Whoever joins is told of it;
// - with no giver written, nobody gave it.
import { atLeast, type Role, rank } from '../auth/can.ts'
import { memberRole } from '../auth/principal.ts'
import type { Clock } from '../core/clock.ts'
import type { Db, Row } from '../db/db.ts'

export type Grant = { brainId: string; role: Role; by: string }
export type LeftOut = { brainId: string; role: Role } | { right: 'admin' | 'create' }
export type Gives = {
  grants: Grant[]
  // Who gave the rights; null: not given.
  adminBy: string | null
  createBy: string | null
  leftOut: LeftOut[]
}
export type Offer = {
  by: string
  grants: Array<{ brainId: string; role: Role }>
  isAdmin?: boolean
  canCreateBrains?: boolean
}
export type Standing = Gives & {
  // What fell since anyone last looked: also in `leftOut`.
  fell: LeftOut[]
  // Whether the link opens anything: there is something it gives, or an active administrator holds it (they may invite to
  // the installation alone).
  valid: boolean
}

export const NOTHING: Gives = { grants: [], adminBy: null, createBy: null, leftOut: [] }

// Every account an invitation stands on, and every brain it names: whoever accepts holds them while it is read.
export const standsOn = (r: Row) => {
  const grants = r.grants as Grant[]
  const accounts = [r.invited_by, r.admin_by, r.create_by, ...grants.map((g) => g.by)]
  return {
    accounts: [...new Set(accounts.filter((x): x is string => typeof x === 'string'))],
    brains: grants.map((g) => g.brainId),
  }
}

// `r`: a whole row of invitations.
export async function standing(db: Db, r: Row): Promise<Standing> {
  const accounts = new Map<string, Row | undefined>()
  const active = async (id: string) => {
    if (!accounts.has(id))
      accounts.set(
        id,
        await db.one<Row>(
          "SELECT kind, is_admin, can_invite FROM accounts WHERE id = $1 AND status = 'active'",
          [id],
        ),
      )
    return accounts.get(id)
  }
  const administers = async (id: unknown) => {
    const a = typeof id === 'string' ? await active(id) : undefined
    return a?.kind === 'person' && Boolean(a.is_admin)
  }
  const brains = new Map(
    (
      await db.query<{ id: string; created_by: string | null }>(
        'SELECT id, created_by FROM brains WHERE id = ANY($1)',
        [standsOn(r).brains],
      )
    ).map((b) => [b.id, b.created_by]),
  )
  const gives = async (g: Grant) => {
    const a = g.by ? await active(g.by) : undefined
    if (!a) return false
    if (await administers(g.by)) return true
    const role = await memberRole(db, g.brainId, g.by)
    if (a.kind === 'person') return atLeast(role, 'curator')
    return Boolean(a.can_invite) && role !== null && brains.get(g.brainId) === g.by
  }
  const out: Gives = { ...NOTHING, grants: [] }
  const fell: LeftOut[] = []
  for (const g of r.grants as Grant[]) {
    // A brain deleted meanwhile is neither given nor missed.
    if (!brains.has(g.brainId)) continue
    if (await gives(g)) out.grants.push(g)
    else fell.push({ brainId: g.brainId, role: g.role })
  }
  if (r.is_admin) {
    if (await administers(r.admin_by)) out.adminBy = String(r.admin_by)
    else fell.push({ right: 'admin' })
  }
  if (r.can_create_brains) {
    if (await administers(r.create_by)) out.createBy = String(r.create_by)
    else fell.push({ right: 'create' })
  }
  const something = out.grants.length > 0 || out.adminBy !== null || out.createBy !== null
  return {
    ...out,
    leftOut: stillOut([...((r.left_out as LeftOut[] | null) ?? []), ...fell], out),
    fell,
    valid: something || (await administers(r.invited_by)),
  }
}

const keyOf = (x: LeftOut) => ('right' in x ? x.right : x.brainId)
// Each thing once, and none that is given after all.
function stillOut(all: LeftOut[], g: Omit<Gives, 'leftOut'>): LeftOut[] {
  const given = new Set<string>(g.grants.map((x) => x.brainId))
  if (g.adminBy) given.add('admin')
  if (g.createBy) given.add('create')
  return [...new Map(all.filter((x) => !given.has(keyOf(x))).map((x) => [keyOf(x), x])).values()]
}

// What stands, and on top what someone gives now. `raise`: a role there only rises, as a service gives it; otherwise the
// one given now is the one that counts, as an administrator does.
export function give(on: Gives, o: Offer, raise: boolean): Gives {
  const grants = [...on.grants]
  for (const { brainId, role } of o.grants) {
    const g = { brainId, role, by: o.by }
    const i = grants.findIndex((x) => x.brainId === brainId)
    if (i < 0) grants.push(g)
    else if (!raise || rank(role) >= rank((grants[i] as Grant).role)) grants[i] = g
  }
  const next = {
    grants,
    adminBy: o.isAdmin ? o.by : on.adminBy,
    createBy: o.canCreateBrains ? o.by : on.createBy,
  }
  return { ...next, leftOut: stillOut(on.leftOut, next) }
}

// What outlives the time of an invitation: the place of first curator in a brain that still waits for this person, on the
// word of who gave it. Never a right.
export async function carried(db: Db, email: string, on: Standing): Promise<Gives> {
  const waiting = await db.query('SELECT id FROM brains WHERE pending_curator_email = $1', [email])
  const ids = new Set(waiting.map((b) => String(b.id)))
  return { ...NOTHING, grants: on.grants.filter((g) => g.role === 'curator' && ids.has(g.brainId)) }
}

// The columns of an invitation that say it, in this order, for whoever writes a row.
export const GIVES = ['grants', 'is_admin', 'admin_by', 'can_create_brains', 'create_by', 'left_out'] as const
export const givesValues = (g: Gives) => [
  JSON.stringify(g.grants),
  g.adminBy !== null,
  g.adminBy,
  g.createBy !== null,
  g.createBy,
  JSON.stringify(g.leftOut),
]
export const saveGives = (db: Db, id: unknown, g: Gives) =>
  db.query(`UPDATE invitations SET ${GIVES.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [
    id,
    ...givesValues(g),
  ])

// The invitation of this email that is open now, with what of it stands.
export async function openFor(
  db: Db,
  clock: Clock,
  email: string,
): Promise<{ by: string; stands: Standing } | undefined> {
  const r = await db.one<Row>(
    'SELECT * FROM invitations WHERE email = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2',
    [email, clock()],
  )
  return r && { by: String(r.invited_by), stands: await standing(db, r) }
}

// The open invitations that stand on this account in any part, whoever holds them now ($1).
export const STANDS_ON = `i.used_at IS NULL AND i.revoked_at IS NULL AND (i.invited_by = $1 OR i.admin_by = $1
  OR i.create_by = $1 OR i.grants @> jsonb_build_array(jsonb_build_object('by', $1::text)))`

// In words, for the audit and for whoever joins without it.
export async function inWords(db: Db, out: LeftOut[]) {
  const names = new Map(
    (
      await db.query<{ id: string; slug: string; name: string }>(
        'SELECT id, slug, name FROM brains WHERE id = ANY($1)',
        [out.flatMap((x) => ('brainId' in x ? [x.brainId] : []))],
      )
    ).map((b) => [b.id, b]),
  )
  const brains = out.flatMap((x) => {
    const b = 'brainId' in x ? names.get(x.brainId) : undefined
    return b && 'role' in x ? [{ name: b.name, words: `${x.role} of ${b.slug}` }] : []
  })
  const isAdmin = out.some((x) => 'right' in x && x.right === 'admin')
  const canCreateBrains = out.some((x) => 'right' in x && x.right === 'create')
  return {
    brains: brains.map((b) => b.name),
    isAdmin,
    canCreateBrains,
    any: brains.length > 0 || isAdmin || canCreateBrains,
    words: [
      ...(isAdmin ? ['administrator'] : []),
      ...(canCreateBrains ? ['creating brains'] : []),
      ...brains.map((b) => b.words),
    ].join(', '),
  }
}
