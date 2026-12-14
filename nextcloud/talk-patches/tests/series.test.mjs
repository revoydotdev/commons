// Keeps patches/series, the patch files and README.md in step.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const series = readFileSync(join(root, 'patches/series'), 'utf8')
	.split('\n')
	.map((l) => l.replace(/#.*/, '').trim())
	.filter(Boolean)
const patchFiles = readdirSync(join(root, 'patches')).filter((f) => f.endsWith('.patch')).sort()
const readme = readFileSync(join(root, 'README.md'), 'utf8')
const prefix = (name) => name.match(/^(\d{4})-/)?.[1]

test('every patch file is listed exactly once and every entry exists', () => {
	assert.equal(new Set(series).size, series.length, 'duplicate entry in patches/series')
	assert.deepEqual([...series].sort(), patchFiles)
})

test('every entry has a 4-digit prefix', () => {
	for (const name of series) {
		assert.ok(prefix(name), `${name} lacks a 4-digit prefix`)
	}
})

test('no two entries share a 4-digit prefix', () => {
	const seen = new Map()
	for (const name of series) {
		const p = prefix(name)
		assert.ok(!seen.has(p), `${name} shares prefix ${p} with ${seen.get(p)}`)
		seen.set(p, name)
	}
})

test('prefixes strictly increase', () => {
	let last = -1
	for (const name of series) {
		const p = Number(prefix(name))
		assert.ok(p > last, `${name} does not follow its predecessor`)
		last = p
	}
})

test('README has a "### <filename>" heading for every entry and none for other patches', () => {
	const headings = [...readme.matchAll(/^### (\S+\.patch)\b/gm)].map((m) => m[1])
	assert.deepEqual([...headings].sort(), [...series].sort())
})
