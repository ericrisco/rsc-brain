// What a screen already holds shows at once and is asked for again when the screen comes back to it (api/fresh.ts).
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { h, options, render } from 'preact'
import { useFresh } from '../../web/src/api/fresh.ts'
import { resetResources, resource } from '../../web/src/api/resource.ts'

describe('asking again on the way back', () => {
  const raf = options.requestAnimationFrame
  const doc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  afterEach(() => {
    if (raf) options.requestAnimationFrame = raf
    else Reflect.deleteProperty(options, 'requestAnimationFrame')
    if (doc) Object.defineProperty(globalThis, 'document', doc)
    else Reflect.deleteProperty(globalThis, 'document')
  })

  it('a list left before its effects ran is asked for again when it is come back to; one just made is not', async () => {
    resetResources()
    Object.assign(globalThis, { document: {} })
    // What a screen does after it is drawn waits until it is let.
    const later: (() => void)[] = []
    options.requestAnimationFrame = (f) => void later.push(f)
    const drawn = async () => {
      await new Promise((go) => setImmediate(go))
      for (const f of later.splice(0)) f()
      await new Promise((go) => setImmediate(go))
    }
    const asked: string[] = []
    const Screen = () => {
      useFresh(
        resource('list', async () => {
          asked.push('list')
        }),
      )
      return null
    }
    const root = { childNodes: [], firstChild: null, nodeType: 1, namespaceURI: '' } as unknown as Element
    render(h(Screen, {}), root)
    // Gone before what it does once drawn.
    render(null, root)
    await drawn()
    assert.equal(asked.length, 1)
    render(h(Screen, {}), root)
    await drawn()
    assert.equal(asked.length, 2, 'it may have changed since')
    resetResources()
    render(null, root)
    render(h(Screen, {}), root)
    await drawn()
    assert.equal(asked.length, 3, 'just made: its first load is fresh')
    render(null, root)
  })
})
