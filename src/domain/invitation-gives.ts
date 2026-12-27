// What an invitation gives is given on someone's word, and stands only while they could still give it. This is the one
// place that knows who gave each thing and whether they still can: whatever opens, accepts, sends again, merges, carries,
// takes over or trims an invitation asks here, and writes back what it answers.
//
// The rules:
// - each thing (a brain at a role, administering, creating brains) stands on whoever gave it. When several did, it stands
//   while one of them still can, at the role that one gave. Holding the invitation is not giving what is in it;
// - an administrator gives anything while they are one; a curator, the brains they curate; a service that may invite, the
//   brains it made and is in, and never a right;
// - what is lost is lost for good: it leaves the invitation for `left_out` the first time anyone looks after it fell, and
//   only being given again brings it back. Whoever joins is told of it;
// - with no giver written, nobody gave it;
// - and the link is someone's too. Whoever was handed the one that works could use it themselves, so it works only while
//   they may have it: an administrator; a curator, while they gave part of it and could give it all; a service, while it
//   gives part of it. Then the invitation stays and the link does not: it has to be sent again.
import { atLeast, type Role, rank } from '../auth/can.ts'
import { memberRole } from '../auth/principal.ts'
import type { Clock } from '../core/clock.ts'
import type { Db, Row } from '../db/db.ts'

type Word = { role: Role; by: string }
// `under`: who else gave this brain, from the highest role down, for when the first can no longer.
export type Grant = Word & { brainId: string; under?: Word[] }
export type LeftOut = { brainId: string; role: Role } | { right: 'admin' | 'create' }
export type Gives = {
  grants: Grant[]
  // Who gave the rights; empty: not given.
  adminBy: string[]
  createBy: string[]
  leftOut: LeftOut[]
}
export type Offer = {
  by: string
  grants: Array<{ brainId: string; role: Role }>
  isAdmin?: boolean
  canCreateBrains?: boolean
}
export type Standing = Gives & {
  // What fell since anyone last looked, a role that is now lower included.
  fell: LeftOut[]
  // Whether what is written is no longer all that stands.
  changed: boolean
  // Whether whoever has the link may still have it.
  linked: boolean
  // Whether whoever sent it last administers now.
  byAdmin: boolean
  // Whether the link opens anything: there is something it gives, or an active administrator holds it (they may invite to
  // the installation alone).
  valid: boolean
  // Whether this account may have its link as it stands now.
  mayHave: (id: string) => Promise<boolean>
}

export const NOTHING: Gives = { grants: [], adminBy: [], createBy: [], leftOut: [] }

const words = ({ role, by, under }: Grant): Word[] => [{ role, by }, ...(under ?? [])]
const grantOf = (brainId: string, [first, ...under]: [Word, ...Word[]]): Grant => ({
  brainId,
  ...first,
  ...(under.length ? { under } : {}),
})

// Every account an invitation stands on, and every brain it names: whoever accepts holds them while it is read.
export const standsOn = (r: Row) => {
  const grants = r.grants as Grant[]
  const accounts = [
    r.invited_by,
    r.link_by,
    ...((r.admin_by as string[] | null) ?? []),
    ...((r.create_by as string[] | null) ?? []),
    ...grants.flatMap((g) => words(g).map((x) => x.by)),
  ]
  return {
    accounts: [...new Set(accounts.filter((x): x is string => typeof x === 'string'))],
    brains: grants.map((g) => g.brainId),
  }
}

// `r`: a whole row of invitations. `without`: an account to leave out, as if it were deactivated already.
export async function standing(db: Db, r: Row, without?: string): Promise<Standing> {
  const accounts = new Map<string, Row | undefined>()
  const active = async (id: string) => {
    if (id === without) return undefined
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
  const gives = async (by: string, brainId: string) => {
    const a = by ? await active(by) : undefined
    if (!a) return false
    if (await administers(by)) return true
    const role = await memberRole(db, brainId, by)
    if (a.kind === 'person') return atLeast(role, 'curator')
    return Boolean(a.can_invite) && role !== null && brains.get(brainId) === by
  }
  const out = { ...NOTHING, grants: [] as Grant[] }
  const fell: LeftOut[] = []
  let changed = false
  for (const g of r.grants as Grant[]) {
    // A brain deleted meanwhile is neither given nor missed.
    if (!brains.has(g.brainId)) continue
    const all = words(g)
    const left: Word[] = []
    for (const x of all) if (await gives(x.by, g.brainId)) left.push(x)
    if (left.length < all.length) changed = true
    const [first, ...under] = left
    if (first) out.grants.push(grantOf(g.brainId, [first, ...under]))
    if (first?.role !== g.role) fell.push({ brainId: g.brainId, role: g.role })
  }
  const right = async (given: unknown, by: unknown, which: 'admin' | 'create') => {
    if (!given) return []
    const all = (by as string[] | null) ?? []
    const left: string[] = []
    for (const id of all) if (await administers(id)) left.push(id)
    if (left.length < all.length || !left.length) changed = true
    if (!left.length) fell.push({ right: which })
    return left
  }
  out.adminBy = await right(r.is_admin, r.admin_by, 'admin')
  out.createBy = await right(r.can_create_brains, r.create_by, 'create')
  const mayHave = async (id: string) => {
    const a = await active(id)
    if (!a) return false
    if (await administers(id)) return true
    const could = await Promise.all(out.grants.map((g) => gives(id, g.brainId)))
    if (a.kind !== 'person') return could.some(Boolean)
    // With nothing of theirs in it, they were only passing it on: as an administrator.
    const gave = out.grants.some((g) => words(g).some((x) => x.by === id))
    return gave && !out.adminBy.length && !out.createBy.length && could.every(Boolean)
  }
  const something = out.grants.length > 0 || out.adminBy.length > 0 || out.createBy.length > 0
  return {
    ...out,
    leftOut: stillOut([...((r.left_out as LeftOut[] | null) ?? []), ...fell], out),
    fell,
    changed,
    linked: typeof r.link_by === 'string' && (await mayHave(r.link_by)),
    byAdmin: await administers(r.link_by),
    valid: something || (await administers(r.invited_by)),
    mayHave,
  }
}

const keyOf = (x: LeftOut) => ('right' in x ? x.right : x.brainId)
// Each thing once, and none that is given after all.
function stillOut(all: LeftOut[], g: Omit<Gives, 'leftOut'>): LeftOut[] {
  const given = new Set<string>(g.grants.map((x) => x.brainId))
  if (g.adminBy.length) given.add('admin')
  if (g.createBy.length) given.add('create')
  return [...new Map(all.filter((x) => !given.has(keyOf(x))).map((x) => [keyOf(x), x])).values()]
}

// Of what fell, what this account may know of: an administrator, all; anyone else, only the brains they curate. Nobody
// learns from an invitation that another exists, nor that it once gave the rights of the installation.
export async function knownTo(db: Db, accountId: string, left: LeftOut[]): Promise<LeftOut[]> {
  const a = await db.one<Row>("SELECT is_admin FROM accounts WHERE id = $1 AND kind = 'person'", [accountId])
  if (a?.is_admin) return left
  const out: LeftOut[] = []
  for (const x of left)
    if ('brainId' in x && atLeast(await memberRole(db, x.brainId, accountId), 'curator')) out.push(x)
  return out
}

// What stands, and what someone gives now. As a service gives it (`raise`), a role there never lowers: theirs goes over or
// under what others gave, by its height. As an administrator gives it, theirs is the one that counts: what others gave stays
// under it, no higher than it, so a role lowered on purpose does not come back when they go.
export function give(on: Gives, o: Offer, raise: boolean): Gives {
  const grants = [...on.grants]
  for (const { brainId, role } of o.grants) {
    const i = grants.findIndex((x) => x.brainId === brainId)
    const before = i < 0 ? [] : words(grants[i] as Grant)
    const mine = before.find((x) => x.by === o.by)
    const now: Word = { role: raise && mine && rank(mine.role) > rank(role) ? mine.role : role, by: o.by }
    const others = before
      .filter((x) => x.by !== o.by)
      .map((x) => (!raise && rank(x.role) > rank(role) ? { ...x, role } : x))
    const over = others.filter((x) => rank(x.role) > rank(now.role))
    const [first, ...under] = [...over, now, ...others.filter((x) => !over.includes(x))]
    const g = grantOf(brainId, [first ?? now, ...under])
    if (i < 0) grants.push(g)
    else grants[i] = g
  }
  const also = (yes: boolean | undefined, by: string[]) =>
    yes ? [o.by, ...by.filter((x) => x !== o.by)] : by
  const next = {
    grants,
    adminBy: also(o.isAdmin, on.adminBy),
    createBy: also(o.canCreateBrains, on.createBy),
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
  g.adminBy.length > 0,
  g.adminBy,
  g.createBy.length > 0,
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
): Promise<{ by: string; linkBy: string | null; stands: Standing } | undefined> {
  const r = await db.one<Row>(
    'SELECT * FROM invitations WHERE email = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2',
    [email, clock()],
  )
  return r && { by: String(r.invited_by), linkBy: r.link_by as string | null, stands: await standing(db, r) }
}

// Who gave what stands, each once: whoever is told when it has to be sent again.
export const giversOf = (g: Gives) => [
  ...new Set([...g.adminBy, ...g.createBy, ...g.grants.flatMap((x) => words(x).map((w) => w.by))]),
]

// The open invitations this account has a part in ($1): it holds them, gave something of them, or has their link.
export const PART_OF = `i.used_at IS NULL AND i.revoked_at IS NULL AND (i.invited_by = $1 OR i.link_by = $1
  OR $1 = ANY(i.admin_by) OR $1 = ANY(i.create_by)
  OR i.grants @> jsonb_build_array(jsonb_build_object('by', $1::text))
  OR i.grants @> jsonb_build_array(jsonb_build_object('under', jsonb_build_array(jsonb_build_object('by', $1::text)))))`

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
