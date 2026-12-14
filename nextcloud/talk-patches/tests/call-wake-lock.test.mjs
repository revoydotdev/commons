import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createCallWakeLock } from '../overlay/src/utils/callWakeLock.js'

const flush = () => new Promise((resolve) => setImmediate(resolve))

function fakeDoc() {
	const listeners = new Map()
	return {
		visibilityState: 'visible',
		addEventListener(type, fn) {
			if (!listeners.has(type)) listeners.set(type, new Set())
			listeners.get(type).add(fn)
		},
		removeEventListener(type, fn) {
			listeners.get(type)?.delete(fn)
		},
		listenerCount(type) {
			return listeners.get(type)?.size ?? 0
		},
		fire(type) {
			for (const fn of [...(listeners.get(type) ?? [])]) fn()
		},
	}
}

function fakeNav() {
	const nav = {
		requests: 0,
		sentinels: [],
		pending: [],
		mode: 'resolve',
		wakeLock: {
			request: (type) => {
				nav.requests += 1
				assert.equal(type, 'screen')
				if (nav.mode === 'reject') {
					return Promise.reject(new Error('denied'))
				}
				const sentinel = {
					released: false,
					releases: 0,
					release() {
						sentinel.releases += 1
						sentinel.released = true
						return Promise.resolve()
					},
				}
				nav.sentinels.push(sentinel)
				return Promise.resolve(sentinel)
			},
		},
	}
	return nav
}

test('unsupported navigator is a no-op and does not throw', () => {
	const doc = fakeDoc()
	const lock = createCallWakeLock({ nav: {}, doc })
	assert.doesNotThrow(() => lock.start())
	assert.doesNotThrow(() => lock.stop())
	assert.equal(doc.listenerCount('visibilitychange'), 0)
	assert.doesNotThrow(() => createCallWakeLock({ nav: undefined, doc }).start())
})

test('start acquires the lock once and a second start is ignored', async () => {
	const nav = fakeNav()
	const doc = fakeDoc()
	const lock = createCallWakeLock({ nav, doc })
	lock.start()
	lock.start()
	await flush()
	assert.equal(nav.requests, 1)
	assert.equal(nav.sentinels.length, 1)
	assert.equal(doc.listenerCount('visibilitychange'), 1)
})

test('re-acquires when visible again after the browser released the sentinel', async () => {
	const nav = fakeNav()
	const doc = fakeDoc()
	const lock = createCallWakeLock({ nav, doc })
	lock.start()
	await flush()
	const [first] = nav.sentinels
	first.released = true // browser dropped it while the page was hidden
	doc.visibilityState = 'hidden'
	doc.fire('visibilitychange')
	assert.equal(nav.requests, 1)
	doc.visibilityState = 'visible'
	doc.fire('visibilitychange')
	await flush()
	assert.equal(nav.requests, 2)
	assert.equal(nav.sentinels.length, 2)
})

test('becoming visible while the lock is still held does not re-acquire', async () => {
	const nav = fakeNav()
	const doc = fakeDoc()
	const lock = createCallWakeLock({ nav, doc })
	lock.start()
	await flush()
	doc.visibilityState = 'visible'
	doc.fire('visibilitychange')
	await flush()
	assert.equal(nav.requests, 1)
})

test('stop releases the sentinel and removes the listener', async () => {
	const nav = fakeNav()
	const doc = fakeDoc()
	const lock = createCallWakeLock({ nav, doc })
	lock.start()
	await flush()
	const [sentinel] = nav.sentinels
	lock.stop()
	lock.stop()
	assert.equal(sentinel.releases, 1)
	assert.equal(doc.listenerCount('visibilitychange'), 0)
	doc.visibilityState = 'hidden'
	doc.fire('visibilitychange')
	doc.visibilityState = 'visible'
	doc.fire('visibilitychange')
	await flush()
	assert.equal(nav.requests, 1)
})

test('a request that resolves after stop() is released immediately', async () => {
	const doc = fakeDoc()
	let resolveRequest
	const sentinel = { released: false, releases: 0, release() { sentinel.releases += 1; return Promise.resolve() } }
	const nav = { wakeLock: { request: () => new Promise((resolve) => { resolveRequest = resolve }) } }
	const lock = createCallWakeLock({ nav, doc })
	lock.start()
	lock.stop()
	resolveRequest(sentinel)
	await flush()
	assert.equal(sentinel.releases, 1)
})

test('a rejecting request does not throw or reject unhandled', async () => {
	const nav = fakeNav()
	nav.mode = 'reject'
	const doc = fakeDoc()
	const lock = createCallWakeLock({ nav, doc })
	assert.doesNotThrow(() => lock.start())
	await flush()
	assert.equal(nav.requests, 1)
	assert.equal(nav.sentinels.length, 0)
	doc.visibilityState = 'hidden'
	doc.fire('visibilitychange')
	doc.visibilityState = 'visible'
	assert.doesNotThrow(() => doc.fire('visibilitychange'))
	await flush()
	assert.doesNotThrow(() => lock.stop())
})

const patch = readFileSync(new URL('../patches/0086-call-wake-lock.patch', import.meta.url), 'utf8')

test('patch replaces upstream useWakeLock with the re-acquiring helper', () => {
	assert.match(patch, /^\+\+\+ b\/src\/components\/CallView\/useWakeLock\.ts$/m)
	assert.match(patch, /\+import \{ createCallWakeLock \} from '\.\.\/\.\.\/utils\/callWakeLock\.js'/)
	assert.match(patch, /\+\tconst wakeLock = createCallWakeLock\(\)\n\+\twakeLock\.start\(\)/)
	assert.match(patch, /\+\t\twakeLock\.stop\(\)/)
	// the one-shot upstream request is gone
	assert.match(patch, /^-\tconst wakeLockRequest = navigator\.wakeLock$/m)
	assert.doesNotMatch(patch, /^\+.*navigator\.wakeLock\.request/m)
})

test('patch does not touch CallView.vue (upstream already calls useWakeLock in setup)', () => {
	assert.doesNotMatch(patch, /CallView\.vue/)
})

test('overlapping requests while one is pending are coalesced', async () => {
	let calls = 0
	let resolveIt
	const nav = { wakeLock: { request: () => { calls++; return new Promise((r) => { resolveIt = r }) } } }
	const listeners = {}
	const doc = { visibilityState: 'visible', addEventListener: (e, f) => { listeners[e] = f }, removeEventListener: () => {} }
	const lock = createCallWakeLock({ nav, doc })
	lock.start()
	listeners.visibilitychange()
	listeners.visibilitychange()
	assert.equal(calls, 1)
	resolveIt({ released: false, release: async () => {} })
	await new Promise((r) => setTimeout(r, 0))
	lock.stop()
})
