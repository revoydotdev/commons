// Hill chart geometry. Pure functions; the SVG and the tests share them so a dot
// always lies exactly on the drawn curve.
//
// Curve: x(t) = LEFT + (RIGHT - LEFT) t,  y(t) = BASE - PEAK sin(pi t),  t in [0, 1].
// Rank 0 is the TOP card of a Deck stack and sits nearest the crest in both
// Uphill and Downhill.

export const VIEW = { w: 600, h: 220, left: 24, right: 576, base: 180, peak: 130 }
export const BANDS = { uphill: [0.04, 0.46], crest: [0.47, 0.53], downhill: [0.54, 0.96] }
export const MAX_DOTS = 14
export const DOT_OFFSET = 9

export function curvePoint(t) {
  return {
    x: VIEW.left + (VIEW.right - VIEW.left) * t,
    y: VIEW.base - VIEW.peak * Math.sin(Math.PI * t),
  }
}

export function curvePath(steps = 64) {
  const pts = []
  for (let i = 0; i <= steps; i++) {
    const { x, y } = curvePoint(i / steps)
    pts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`)
  }
  return pts.join(' ')
}

/** Position along the curve for the card at `rank` of `n` visible cards in `phase`. */
export function dotT(phase, rank, n) {
  const [a, b] = BANDS[phase]
  const f = (rank + 0.5) / Math.max(1, n)
  return phase === 'uphill' ? a + (b - a) * (1 - f) : a + (b - a) * f
}

/** Dot centre: the curve point pushed DOT_OFFSET along the upward normal. */
export function dotPoint(t) {
  const p = curvePoint(t)
  const tx = VIEW.right - VIEW.left
  const ty = -VIEW.peak * Math.PI * Math.cos(Math.PI * t)
  const len = Math.hypot(tx, ty)
  return { x: p.x + (ty / len) * DOT_OFFSET, y: p.y + (-tx / len) * DOT_OFFSET, curve: p }
}

/**
 * @param {{uphill?:object[], crest?:object[], downhill?:object[]}} phases
 * @returns {{dots:object[], overflow:{uphill:number, crest:number, downhill:number}}}
 */
export function layout(phases) {
  const dots = []
  const overflow = { uphill: 0, crest: 0, downhill: 0 }
  for (const phase of ['uphill', 'crest', 'downhill']) {
    const cards = Array.isArray(phases?.[phase]) ? phases[phase] : []
    const shown = cards.slice(0, MAX_DOTS)
    overflow[phase] = cards.length - shown.length
    shown.forEach((card, i) => {
      const t = dotT(phase, i, shown.length)
      const { x, y } = dotPoint(t)
      dots.push({ ...card, phase, t, x, y })
    })
  }
  return { dots, overflow }
}

export function summaryText(counts) {
  const c = counts || {}
  return `${c.uphill || 0} uphill, ${c.crest || 0} at the crest, ${c.downhill || 0} downhill, ${c.done || 0} done`
}
