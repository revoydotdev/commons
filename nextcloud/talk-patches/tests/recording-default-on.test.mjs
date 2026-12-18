import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const patch = readFileSync(new URL('../patches/0026-recording-default-on-admin-stop.patch', import.meta.url), 'utf8')
const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).join('\n')

test('recording is on unless a room explicitly says record:false, and only in group/public rooms', () => {
  assert.match(added, /public static function commonsRecordingOn\(/)
  assert.match(added, /\[Room::TYPE_GROUP, Room::TYPE_PUBLIC\]/)
  assert.match(added, /!is_array\(\$settings\) \|\| \(\$settings\['record'\] \?\? true\) !== false/)
})

test('auto-start and manual start both use the default-on rule', () => {
  assert.match(removed, /\(\$settings\['record'\] \?\? false\) !== true\) \{/)
  assert.match(added, /if \(!\\OCA\\Talk\\Service\\RecordingService::commonsRecordingOn\(\$this->config, \$room\)\) \{/)
  assert.match(added, /\|\| !RecordingService::commonsRecordingOn\(/)
})

test('only proj-superadmin members can stop a recording', () => {
  const stop = added.slice(added.indexOf('Commons 0026: recording is on by default and only global admins'))
  assert.match(stop, /isInGroup\(\$this->userId, 'proj-superadmin'\)/)
  assert.match(stop, /'admin_only'/)
})

test('the settings switch is locked on for anyone ProjectHub says cannot turn recording off', () => {
  assert.match(added, /const canTurnOff = ref\(false\)/)
  assert.match(added, /canTurnOff\.value = data\?\.canTurnOff === true/)
  assert.match(added, /<NcCheckboxRadioSwitch v-model="record" :disabled="record && !canTurnOff">/)
})
