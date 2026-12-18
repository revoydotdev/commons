import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0034-pip-in-click-chromium-only.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')

test('the floating window opens inside the share click only in Chromium browsers', () => {
  assert.match(added, /const commonsChromium = !!navigator\.userAgentData\?\.brands\?\.some\(\(b\) => \/Chromium\/i\.test\(b\.brand\)\)/)
  assert.match(added, /if \(commonsChromium && this\.pip\.supported\(\) && !this\.pip\.state\.window\) \{/)
})

test('the Chromium check works on real brand lists', () => {
  const isChromium = (nav) => !!nav.userAgentData?.brands?.some((b) => /Chromium/i.test(b.brand))
  assert.equal(isChromium({ userAgentData: { brands: [{ brand: 'Google Chrome' }, { brand: 'Chromium' }, { brand: 'Not.A/Brand' }] } }), true)
  assert.equal(isChromium({ userAgentData: { brands: [{ brand: 'Microsoft Edge' }, { brand: 'Chromium' }] } }), true)
  assert.equal(isChromium({}), false) // Firefox and Safari have no userAgentData
})
