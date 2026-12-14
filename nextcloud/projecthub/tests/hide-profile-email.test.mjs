// Profile pages never show a member's email by default (owner decision 2026-12-02).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('..', import.meta.url).pathname
const job = readFileSync(`${root}lib/BackgroundJob/HideProfileEmail.php`, 'utf8')
const info = readFileSync(`${root}appinfo/info.xml`, 'utf8')

test('the hourly job is registered', () => {
  assert.match(info, /<job>OCA\\ProjectHub\\BackgroundJob\\HideProfileEmail<\/job>/)
  assert.match(job, /setInterval\(3600\)/)
})

test('each account is handled once, so a later choice to show the email is kept', () => {
  assert.match(job, /getUserValue\(\$uid, self::APP, self::MARK, ''\) === '1'/)
  assert.match(job, /setUserValue\(\$uid, self::APP, self::MARK, '1'\)/)
  assert.match(job, /setVisibility\(IAccountManager::PROPERTY_EMAIL, self::HIDE\)/)
  // The core mapper lives in OC\Core\Db (OC\Profile\ProfileConfigMapper does not exist).
  assert.match(job, /'OC\\\\Core\\\\Db\\\\ProfileConfigMapper'/)
})
