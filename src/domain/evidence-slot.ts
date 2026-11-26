// The daily slot of an account on an item (spec learning-memory C2, plan §11.2.4): «one fact of use a day, the same for
// and against». Pure: a state and a fact give the new state and the lines to write. Two sentences hold it, and
// test/evidence/slot.test.ts proves them on every sequence of up to 6 facts:
//   - the net of a slot's lines is +0.5 for when it ends «used», +0.25 against when it ends «unused», 0 when empty;
//   - the end depends only on the set of facts, not their order: «used» wins.
export type SlotState = 'empty' | 'unused' | 'used'
export type SlotFact = 'used' | 'useful' | 'unused'
export type SlotLine = { fact: string; side: 'for' | 'against'; weight: string }

export const USE = '0.50'
export const UNUSED = '0.25'

export function slotStep(state: SlotState, fact: SlotFact): { state: 'unused' | 'used'; lines: SlotLine[] } {
  if (state === 'used') return { state: 'used', lines: [] }
  if (fact === 'unused') {
    if (state === 'unused') return { state: 'unused', lines: [] }
    return { state: 'unused', lines: [{ fact: 'unused', side: 'against', weight: UNUSED }] }
  }
  const use: SlotLine = { fact, side: 'for', weight: USE }
  if (state === 'unused')
    return {
      state: 'used',
      lines: [{ fact: 'unused_retracted', side: 'against', weight: `-${UNUSED}` }, use],
    }
  return { state: 'used', lines: [use] }
}
