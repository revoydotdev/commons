// 0088-returning-guest-keeps-name.patch: a returning guest is not asked for their name again.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { chooseGuestName } from '../overlay/src/utils/guestNameRestore.js'

const patch = readFileSync(new URL('../patches/0088-returning-guest-keeps-name.patch', import.meta.url), 'utf8')

test('the server name wins and is not sent back', () => {
	assert.deepEqual(chooseGuestName('Ana', 'Old'), { name: 'Ana', pushToServer: false })
	assert.deepEqual(chooseGuestName('  Ana ', ''), { name: 'Ana', pushToServer: false })
})

test('without a server name, the remembered one is used and saved on the server', () => {
	assert.deepEqual(chooseGuestName('', 'Ana'), { name: 'Ana', pushToServer: true })
	assert.deepEqual(chooseGuestName(undefined, ' Ana '), { name: 'Ana', pushToServer: true })
})

test('no name anywhere keeps the prompt', () => {
	assert.deepEqual(chooseGuestName('', ''), { name: '', pushToServer: false })
	assert.deepEqual(chooseGuestName(null, undefined), { name: '', pushToServer: false })
	assert.deepEqual(chooseGuestName('   ', 42), { name: '', pushToServer: false })
})

test('the join response carries the guest attendee name for anonymous guests only', () => {
	assert.match(patch, /\+\t\tif \(\$this->userId === null && \$authenticatedEmailGuest === null && \$participant->isGuest\(\)\) \{/)
	assert.match(patch, /\+\t\t\t\$data\['commonsGuestDisplayName'\] = \$participant->getAttendee\(\)->getDisplayName\(\);/)
	assert.match(patch, /\+\t\t\$response = new DataResponse\(\$data, Http::STATUS_OK, \$headers\);/)
})

test('both join paths restore the name right after the participant is set, and never throw', () => {
	assert.match(patch, /\+\t\t\tuseGuestNameStore\(\)\.commonsRestoreFromJoin\(token, response\.data\.ocs\.data\)/)
	assert.match(patch, /\+\t\t\t\tuseGuestNameStore\(pinia\)\.commonsRestoreFromJoin\(this\.currentRoomToken, response\.data\.ocs\.data\)/)
	assert.match(patch, /\+\t\tif \(!actorStore\.isActorGuest \|\| actorStore\.displayName \|\| !actorStore\.actorId\) \{/)
	assert.match(patch, /\+\t\t\tcommonsRestoreFromJoinUnsafe\(token, data\)\n\+\t\t\} catch \(error\) \{/)
})
