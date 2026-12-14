import { describe, expect, it } from 'vitest'
import { deletePlan, dueState, findCard, keyboardTarget, nextColumnOrder, normalize, planCardMove, planColumnMove } from './model.js'

const stacks = () => [
  { id: 2, title: 'Doing', order: 1, cards: [{ id: 21, order: 0 }, { id: 22, order: 1 }, { id: 23, order: 2, archived: true }] },
  { id: 1, title: 'Todo', order: 0, cards: [{ id: 11, order: 1 }, { id: 10, order: 0 }] },
  { id: 3, title: 'Done', order: 1, cards: [] },
]
const ids = (col) => col.cards.map((c) => c.id)

describe('normalize', () => {
  it('sorts stacks and cards by order then id and drops archived cards', () => {
    const cols = normalize(stacks())
    expect(cols.map((c) => c.id)).toEqual([1, 2, 3])
    expect(ids(cols[0])).toEqual([10, 11])
    expect(ids(cols[1])).toEqual([21, 22])
  })
  it('tolerates junk', () => {
    expect(normalize(null)).toEqual([])
    expect(normalize([{ id: 1, title: 'x' }])[0].cards).toEqual([])
  })
})

describe('planCardMove', () => {
  const cols = normalize(stacks())
  it('moves across columns and reports the order Deck needs', () => {
    const plan = planCardMove(cols, 10, 2, 1)
    expect(plan.stackId).toBe(2)
    expect(plan.order).toBe(1)
    expect(ids(plan.columns[1])).toEqual([21, 10, 22])
    expect(ids(plan.columns[0])).toEqual([11])
    expect(plan.columns[1].cards[1].stackId).toBe(2)
    expect(ids(cols[0])).toEqual([10, 11]) // input untouched
  })
  it('reorders inside a column', () => {
    const plan = planCardMove(cols, 21, 2, 1)
    expect(ids(plan.columns[1])).toEqual([22, 21])
  })
  it('clamps the index and returns null for a no-op or unknown ids', () => {
    expect(ids(planCardMove(cols, 10, 3, 99).columns[2])).toEqual([10])
    expect(planCardMove(cols, 10, 1, 0)).toBeNull()
    expect(planCardMove(cols, 999, 1, 0)).toBeNull()
    expect(planCardMove(cols, 10, 999, 0)).toBeNull()
  })
})

describe('keyboardTarget', () => {
  const cols = normalize(stacks())
  it('moves up and down inside a column and stops at the edges', () => {
    expect(keyboardTarget(cols, 11, 'up')).toEqual({ stackId: 1, index: 0 })
    expect(keyboardTarget(cols, 10, 'up')).toBeNull()
    expect(keyboardTarget(cols, 10, 'down')).toEqual({ stackId: 1, index: 1 })
    expect(keyboardTarget(cols, 11, 'down')).toBeNull()
  })
  it('moves between columns keeping the position when possible', () => {
    expect(keyboardTarget(cols, 11, 'right')).toEqual({ stackId: 2, index: 1 })
    expect(keyboardTarget(cols, 22, 'right')).toEqual({ stackId: 3, index: 0 })
    expect(keyboardTarget(cols, 10, 'left')).toBeNull()
    expect(keyboardTarget(cols, 999, 'left')).toBeNull()
  })
})

describe('column helpers', () => {
  const cols = [
    { id: 1, order: 0, cards: [] }, { id: 2, order: 0, cards: [] }, { id: 3, order: 0, cards: [] },
  ]
  it('planColumnMove renumbers to 0..n-1 and returns only changes', () => {
    expect(planColumnMove(cols, 3, 0).map((c) => c.id)).toEqual([1, 2])
  })
  it('planColumnMove treats equal legacy orders as changed', () => {
    expect(planColumnMove(cols, 1, 0).map((c) => c.id)).toEqual([2, 3])
  })
  it('nextColumnOrder appends', () => {
    expect(nextColumnOrder([])).toBe(0)
    expect(nextColumnOrder([{ order: 4 }, { order: 2 }])).toBe(5)
  })
})

describe('deletePlan', () => {
  const cols = normalize(stacks())
  it('moves cards to the end of the target', () => {
    const plan = deletePlan(cols, 1, 'move', 2)
    expect(plan.moves).toEqual([{ cardId: 10, toStackId: 2, order: 2 }, { cardId: 11, toStackId: 2, order: 3 }])
  })
  it('archives', () => {
    expect(deletePlan(cols, 1, 'archive').archives).toEqual([10, 11])
  })
  it('refuses to move into itself or nowhere', () => {
    expect(() => deletePlan(cols, 1, 'move', 1)).toThrow()
    expect(() => deletePlan(cols, 1, 'move', null)).toThrow()
  })
})

describe('misc', () => {
  it('findCard', () => {
    expect(findCard(normalize(stacks()), 22).index).toBe(1)
    expect(findCard([], 1)).toBeNull()
  })
  it('dueState', () => {
    const now = Date.parse('2026-10-22T12:00:00Z')
    expect(dueState('2026-10-21T00:00:00Z', now)).toBe('overdue')
    expect(dueState('2026-10-22T20:00:00Z', now)).toBe('soon')
    expect(dueState('2026-11-01T00:00:00Z', now)).toBe('later')
    expect(dueState(null, now)).toBeNull()
  })
})
