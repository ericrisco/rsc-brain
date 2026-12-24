// The sums behind the charts of the overview (spec overview-charts).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  change,
  labelled,
  rangeOf,
  shadeOf,
  sparkPath,
  squarify,
  stepLabel,
  ticks,
} from '../../web/src/lib/charts.ts'

describe('the charts of the overview, without the DOM', () => {
  it('an axis has round, whole marks that reach the largest value', () => {
    assert.deepEqual(ticks(0), [0, 1])
    assert.deepEqual(ticks(3), [0, 1, 2, 3])
    assert.deepEqual(ticks(487), [0, 200, 400, 600])
    assert.deepEqual(ticks(77_786), [0, 20_000, 40_000, 60_000, 80_000])
    for (let max = 1; max < 3000; max += 7) {
      const t = ticks(max)
      assert.ok((t.at(-1) as number) >= max && t.every(Number.isInteger) && t.length <= 6, `${max}: ${t}`)
    }
  })

  it('the map gives each area its share, inside the frame and without overlaps', () => {
    const values = [926, 752, 667, 400, 230, 90, 40, 12, 3, 1]
    const boxes = squarify(values, 600, 300)
    const total = values.reduce((a, b) => a + b, 0)
    assert.equal(boxes.length, values.length)
    boxes.forEach((b, i) => {
      assert.ok(Math.abs(b.w * b.h - ((values[i] as number) / total) * 600 * 300) < 0.01)
      assert.ok(b.x >= -0.001 && b.y >= -0.001 && b.x + b.w <= 600.001 && b.y + b.h <= 300.001)
      for (const o of boxes.slice(i + 1))
        assert.ok(
          b.x + b.w <= o.x + 0.001 ||
            o.x + o.w <= b.x + 0.001 ||
            b.y + b.h <= o.y + 0.001 ||
            o.y + o.h <= b.y + 0.001,
        )
    })
    const first = boxes[0] as { w: number; h: number }
    assert.ok(Math.max(first.w / first.h, first.h / first.w) < 2, 'the largest is near a square')
    assert.deepEqual(squarify([], 600, 300), [])
    assert.deepEqual(squarify([5], 600, 300), [{ x: 0, y: 0, w: 600, h: 300 }])
  })

  it('compares only with something, and shades by the share that is up to date', () => {
    assert.equal(change(150, 100), 50)
    assert.equal(change(0, 100), -100)
    assert.equal(change(5, 0), null)
    assert.equal(change(5, undefined), null)
    assert.deepEqual(
      [shadeOf(0, 10), shadeOf(2, 10), shadeOf(5, 10), shadeOf(9, 10), shadeOf(10, 10)],
      [0, 0, 2, 3, 4],
    )
  })

  it('says a day as the server counted it, and names the last point', () => {
    assert.equal(stepLabel('2026-12-24', 'day', 'en-GB'), '24 Dec')
    assert.match(stepLabel('2026-12-24', 'day', 'es-ES', true), /^jue,? 24 dic$/)
    assert.deepEqual([...labelled(7, 700, 60)].sort(), [0, 1, 2, 3, 4, 5, 6])
    const few = labelled(90, 600, 60)
    assert.ok(few.has(89) && few.size <= 10)
    assert.equal(rangeOf('30'), 30)
    assert.equal(rangeOf('31'), 7)
    assert.equal(sparkPath([1, 2, 3], 100, 10), 'M0.0 10.0L50.0 5.0L100.0 0.0')
    assert.equal(sparkPath([1], 100, 10), '')
  })
})
