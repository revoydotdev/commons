// Groups activity items by local calendar day, preserving input order.
// Items without a usable ts go in a final 'Earlier' group.

function pad(n) {
  return String(n).padStart(2, '0')
}

function dayKeyFromDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function labelFor(d, nowMs, locale) {
  const now = new Date(nowMs)
  const key = dayKeyFromDate(d)
  if (key === dayKeyFromDate(now)) return 'Today'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (key === dayKeyFromDate(yesterday)) return 'Yesterday'
  try {
    return d.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' })
  } catch (e) {
    return key
  }
}

export function groupByDay(items, nowMs = Date.now(), locale) {
  const groups = new Map()
  let earlier = null

  for (const item of items || []) {
    const raw = item ? item.ts : undefined
    const num = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)
    if (Number.isNaN(num)) {
      if (!earlier) earlier = { key: 'earlier', label: 'Earlier', items: [] }
      earlier.items.push(item)
      continue
    }
    const d = new Date(num * 1000)
    const key = dayKeyFromDate(d)
    if (!groups.has(key)) {
      groups.set(key, { key, label: labelFor(d, nowMs, locale), items: [] })
    }
    groups.get(key).items.push(item)
  }

  const out = [...groups.values()]
  if (earlier) out.push(earlier)
  return out
}
