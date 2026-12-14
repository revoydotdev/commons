// Reuse/remount decision for cached tab views that cannot refresh themselves.
export const STALE_MS = 60_000

export function createViewCache({ now = () => Date.now(), staleMs = STALE_MS } = {}) {
  const left = new Map() // key -> { at, writes }
  const gens = new Map() // tab -> generation
  return {
    deactivated(key, writeVersion) {
      left.set(key, { at: now(), writes: writeVersion })
    },
    // True when the cached instance for `key` must be dropped.
    shouldRemount(key, at = now(), writeVersion = 0) {
      const e = left.get(key)
      if (!e) return false
      return at - e.at > staleMs || writeVersion !== e.writes
    },
    generation(tab) {
      return gens.get(tab) || 0
    },
    bump(tab) {
      gens.set(tab, (gens.get(tab) || 0) + 1)
    },
    forget(key) {
      left.delete(key)
    },
  }
}
