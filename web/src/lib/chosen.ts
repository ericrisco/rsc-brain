// What a person chose in «Review later», so opening a change to look at it, or reading the page again, does not lose the
// rest. Only the ids, in this tab. A change that was decided leaves every choice.
const PREFIX = 'rscb:chosen:'
const store = (): Storage | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

export const chosenKey = (account: string, slug: string, state: string, since: string) =>
  `${PREFIX}${account}:${slug}:${state}:${since}`

export function chosenIn(key: string, s = store()): ReadonlySet<string> {
  try {
    const ids: unknown = JSON.parse(s?.getItem(key) ?? '[]')
    return new Set(Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

export function saveChosen(key: string, ids: ReadonlySet<string>, s = store()): void {
  try {
    if (ids.size) s?.setItem(key, JSON.stringify([...ids]))
    else s?.removeItem(key)
  } catch {
    // A full or closed store only means the choice lasts as long as the screen.
  }
}

export function dropChosen(id: string, s = store()): void {
  if (!s) return
  for (const key of Array.from({ length: s.length }, (_, i) => s.key(i))) {
    if (!key?.startsWith(PREFIX)) continue
    const ids = new Set(chosenIn(key, s))
    if (ids.delete(id)) saveChosen(key, ids, s)
  }
}
