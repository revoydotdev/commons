import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const read = (p) => readFileSync(join(here, p), 'utf8')

// A bare "1fr" track has min-content as its minimum, so one long unbreakable
// filename widens the whole column past a 390px viewport. Every track must be
// minmax(0, ...) (or a minmax whose floor can shrink).
describe('grid tracks cannot be widened by content', () => {
  const sources = ['App.vue', 'components/ActivityFeed.vue', 'components/AssignmentList.vue', 'components/ProjectHeader.vue', 'components/ToolCard.vue', 'components/previews/PreviewShell.vue']

  it.each(sources)('%s has no bare 1fr track', (file) => {
    const decls = [...read(file).matchAll(/grid-template-columns:\s*([^;]+);/g)].map((m) => m[1])
    for (const d of decls) {
      expect(d).not.toMatch(/(^|[\s(,])1fr\b(?!\))/)
      expect(d).toMatch(/minmax\(\s*(0|min\()/)
    }
  })

  it('App.vue defines the two main grids with minmax(0, 1fr)', () => {
    const css = read('App.vue')
    expect(css).toMatch(/\.ph-tools\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(css).toMatch(/\.ph-columns\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  })

  it('tool cards share one row height', () => {
    expect(read('App.vue')).toMatch(/\.ph-tools\s*\{[^}]*grid-auto-rows:\s*1fr/)
  })

  it('preview rows and list links can shrink and ellipsize', () => {
    const css = read('components/previews/PreviewShell.vue')
    expect(css).toMatch(/\.ph-row\)\s*\{\s*min-width:\s*0/)
    expect(css).toMatch(/\.ph-row__link\)\s*\{[^}]*text-overflow:\s*ellipsis/)
  })
})
