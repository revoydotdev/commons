// Commons 0077: no personal copy of a meeting that goes to a group calendar (static checks of the patch).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const patch = readFileSync(join(root, 'patches/0077-no-personal-copy-in-group-rooms.patch'), 'utf8')

test('the copy is offered only when no project calendar was found', () => {
	assert.match(patch, /^\+const offerMyCalendarCopy = computed\(\(\) => personalCalendar\.value !== null && projectCalendarUri\.value === null\)$/m)
})

test('the save skips the copy unless it is offered', () => {
	assert.match(patch, /^\+\t\tif \(offerMyCalendarCopy\.value && addToMyCalendar\.value && mine && mine\.uri !== selectedCalendar\.value\.uri\) \{$/m)
})

test('the Add To My Calendar section renders only when offered', () => {
	assert.match(patch, /^\+\t\t\t\t<template v-if="offerMyCalendarCopy">$/m)
	assert.match(patch, /^-\t\t\t\t<template v-if="personalCalendar">$/m)
})

test('a meeting in the group calendar links to the group Calendar page', () => {
	assert.match(patch, /^\+\t\t\t\? generateUrl\('\/apps\/projecthub\/p\/\{id\}\/schedule', \{ id: data\.projectId \}\)$/m)
	assert.match(patch, /^\+\t\t\tconst href = \(projectPageUrl\.value && event\.calendarUri === projectCalendarUri\.value\)$/m)
	// other calendars keep the stock Calendar app link
	assert.match(patch, /^\+\t\t\t\t: isCalendarEnabled \? \(event\.calendarAppUrl \?\? undefined\) : undefined$/m)
})
