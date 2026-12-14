// Pure kanban logic for the To-dos view: no DOM, no network. Deck orders cards
// by `order` then id inside a stack, and stacks the same way; all helpers keep
// that convention and return NEW arrays (callers swap them in for optimistic UI).

const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || Number(a.id) - Number(b.id)

/** Deck's GET .../stacks payload -> columns with sorted cards (archived cards dropped). */
export function normalize(stacks) {
  return (Array.isArray(stacks) ? stacks : [])
    .map((s) => ({
      id: s.id,
      title: s.title,
      order: s.order,
      cards: (Array.isArray(s.cards) ? s.cards : []).filter((c) => !c.archived).slice().sort(byOrder),
    }))
    .sort(byOrder)
}

export function findCard(columns, cardId) {
  for (const col of columns) {
    const index = col.cards.findIndex((c) => c.id === cardId)
    if (index >= 0) return { column: col, index, card: col.cards[index] }
  }
  return null
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n))

/**
 * Move a card to `toIndex` of column `toStackId`.
 * @returns {{columns:object[], stackId:number, order:number}|null} null when nothing changes
 */
export function planCardMove(columns, cardId, toStackId, toIndex) {
  const from = findCard(columns, cardId)
  const target = columns.find((c) => c.id === toStackId)
  if (!from || !target) return null
  const without = target.cards.filter((c) => c.id !== cardId)
  const index = clamp(toIndex, 0, without.length)
  if (from.column.id === toStackId && from.index === index) return null
  const moved = { ...from.card, stackId: toStackId }
  const next = columns.map((col) => {
    if (col.id === from.column.id && col.id !== toStackId) {
      return { ...col, cards: col.cards.filter((c) => c.id !== cardId) }
    }
    if (col.id === toStackId) {
      const cards = without.slice()
      cards.splice(index, 0, moved)
      return { ...col, cards }
    }
    return col
  })
  return { columns: next, stackId: toStackId, order: index }
}

/** Keyboard move target for 'left' | 'right' | 'up' | 'down', or null at an edge. */
export function keyboardTarget(columns, cardId, dir) {
  const at = findCard(columns, cardId)
  if (!at) return null
  const pos = columns.findIndex((c) => c.id === at.column.id)
  if (dir === 'up') return at.index > 0 ? { stackId: at.column.id, index: at.index - 1 } : null
  if (dir === 'down') return at.index < at.column.cards.length - 1 ? { stackId: at.column.id, index: at.index + 1 } : null
  const next = columns[dir === 'left' ? pos - 1 : pos + 1]
  return next ? { stackId: next.id, index: Math.min(at.index, next.cards.length) } : null
}

/** New 0..n-1 orders after moving a column; only columns whose order changes are returned. */
export function planColumnMove(columns, stackId, toIndex) {
  const from = columns.findIndex((c) => c.id === stackId)
  if (from < 0) return []
  const list = columns.slice()
  const [col] = list.splice(from, 1)
  list.splice(clamp(toIndex, 0, list.length), 0, col)
  return list
    .map((c, i) => ({ id: c.id, order: i, was: columns.find((o) => o.id === c.id).order }))
    .filter((c) => Number(c.was) !== c.order)
    .map(({ id, order }) => ({ id, order }))
}

/** Order for a new column appended at the end. */
export function nextColumnOrder(columns) {
  return columns.reduce((m, c) => Math.max(m, (Number(c.order) || 0) + 1), 0)
}

/**
 * What to do with a column's cards before deleting it.
 * mode 'move' relocates them to the end of `targetStackId`; 'archive' archives them.
 */
export function deletePlan(columns, stackId, mode, targetStackId) {
  const col = columns.find((c) => c.id === stackId)
  if (!col) return { moves: [], archives: [] }
  if (mode === 'archive') return { moves: [], archives: col.cards.map((c) => c.id) }
  const target = columns.find((c) => c.id === targetStackId && c.id !== stackId)
  if (!target) throw new Error('A target column is required to keep the cards')
  const base = target.cards.length
  return { moves: col.cards.map((c, i) => ({ cardId: c.id, toStackId: target.id, order: base + i })), archives: [] }
}

export function dueState(duedate, now = Date.now()) {
  if (!duedate) return null
  const t = Date.parse(duedate)
  if (Number.isNaN(t)) return null
  if (t < now) return 'overdue'
  return t - now < 86400000 ? 'soon' : 'later'
}
