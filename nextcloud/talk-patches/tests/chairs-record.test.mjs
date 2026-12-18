import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0042-chairs-record.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')
const resolver = readFileSync(new URL('../overlay/lib/Commons/ProjectTierResolver.php', import.meta.url), 'utf8')

test('start and stop no longer require moderator or proj-superadmin; they ask mayRecord', () => {
  assert.equal((added.match(/#\[RequireLoggedInParticipant\]/g) || []).length, 2)
  assert.equal((removed.match(/#\[RequireLoggedInModeratorParticipant\]/g) || []).length, 2)
  assert.equal((added.match(/ProjectTierResolver::mayRecord\(\$this->room, \$this->userId\)/g) || []).length, 2)
  assert.doesNotMatch(added, /isInGroup\(\$this->userId, 'proj-superadmin'\)/)
})

test('start still requires the room to allow recording and video status', () => {
  const ctrl = patch.split('@@').find((h) => h.includes('commonsRecordingOn'))
  assert.ok(ctrl, 'commonsRecordingOn check kept in context')
})

test('mayRecord: admins anywhere, otherwise effective chair of the room project, fails closed', () => {
  const fn = resolver.slice(resolver.indexOf('public static function mayRecord'), resolver.indexOf('public static function invalidateRoomMap'))
  assert.match(fn, /role\(\$groups, \[\]\) === ProjectTierPolicy::ROLE_ADMIN/)
  assert.match(fn, /if \(\$slugs === null \|\| \$slugs === \[\]\) \{\n\t+return false;/)
  assert.match(fn, /=== ProjectTierPolicy::ROLE_CHAIR/)
  assert.match(fn, /catch \(\\Throwable \$e\) \{[\s\S]*return false;/)
  assert.doesNotMatch(fn, /enforced\(\)/)
})

test('the in-call button follows ProjectHub canManage only', () => {
  assert.match(added, /const mayManage = computed\(\(\) => canManage\.value\)/)
  assert.match(removed, /PARTICIPANT\.TYPE\.MODERATOR/)
})
