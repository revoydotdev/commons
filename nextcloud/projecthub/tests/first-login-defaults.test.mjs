// New members start with every notification off (owner decision 2026-12-02).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url).pathname
const app = readFileSync(`${root}lib/AppInfo/Application.php`, 'utf8')
const listener = readFileSync(`${root}lib/Listeners/FirstLoginDefaultsListener.php`, 'utf8')

test('the first-login listener is registered on UserFirstTimeLoggedInEvent', () => {
  assert.match(app, /registerEventListener\(UserFirstTimeLoggedInEvent::class, FirstLoginDefaultsListener::class\)/)
})

test('it turns ProjectHub email and every Activity email/notification off, per user', () => {
  assert.match(listener, /KEY_GLOBAL, 'off'\]/)
  assert.match(listener, /KEY_PERSONAL_NOW, '0'\]/)
  assert.match(listener, /'notify_email_' \. \$type, '0'\]/)
  assert.match(listener, /'notify_notification_' \. \$type, '0'\]/)
  // Never an app-wide default: that would change every existing member too.
  assert.doesNotMatch(listener, /setAppValue/)
})
