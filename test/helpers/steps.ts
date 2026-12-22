// How many steps some work takes, counted and not timed, so a busy machine changes nothing: each value a loop or a spread
// takes from an array, a Map or a Set; each look in a Map or a Set; each call an array method makes; and for the methods
// that go through the array by themselves (includes, join, slice, sort…), its length. It does not see a loop that counts
// with a number, nor what the database does.
type Method = (this: unknown, ...a: unknown[]) => unknown
type Owner = Record<string, unknown>

const nextOf = (x: Iterable<unknown>) => Object.getPrototypeOf(x[Symbol.iterator]()) as Owner
const ONE: Array<[Owner, string[]]> = [
  [nextOf([]), ['next']],
  [nextOf(new Set()), ['next']],
  [nextOf(new Map()), ['next']],
  [Set.prototype as unknown as Owner, ['add', 'has', 'delete']],
  [Map.prototype as unknown as Owner, ['get', 'set', 'has', 'delete']],
]
const CALLS = [
  'map',
  'filter',
  'find',
  'findIndex',
  'findLast',
  'some',
  'every',
  'flatMap',
  'forEach',
  'reduce',
]
const LENGTH = ['includes', 'indexOf', 'lastIndexOf', 'join', 'slice', 'concat', 'sort']

export async function steps(work: () => unknown): Promise<number> {
  let n = 0
  const undo: Array<() => void> = []
  const put = (owner: Owner, name: string, make: (was: Method) => Method) => {
    const was = Object.getOwnPropertyDescriptor(owner, name) as PropertyDescriptor
    Object.defineProperty(owner, name, { ...was, value: make(was.value as Method) })
    undo.push(() => Object.defineProperty(owner, name, was))
  }
  const list = Array.prototype as unknown as Owner
  for (const [owner, names] of ONE)
    for (const name of names)
      put(
        owner,
        name,
        (was) =>
          function (...a) {
            n += 1
            return was.apply(this, a)
          },
      )
  for (const name of CALLS)
    put(
      list,
      name,
      (was) =>
        function (f, ...a) {
          const counted: Method = function (...x) {
            n += 1
            return (f as Method).apply(this, x)
          }
          return was.call(this, counted, ...a)
        },
    )
  for (const name of LENGTH)
    put(
      list,
      name,
      (was) =>
        function (...a) {
          n += (this as unknown[]).length
          return was.apply(this, a)
        },
    )
  try {
    await work()
    return n
  } finally {
    for (const back of undo) back()
  }
}
