// The PHP mirror of the add-to-calendar builder must give byte-identical answers to the TypeScript one
// (which src/utils/__tests__/calendarLinks.test.ts pins to the same fixtures), and the Talk build must ship
// the very file the frontend uses. PHP runs through the harness (php, or docker php:8.3-cli).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';

const appDir = new URL('../', import.meta.url).pathname;
const hasPhp = spawnSync('php', ['-v']).status === 0;
const harness = 'tests/php/calendar-links-harness.php';
const [cmd, args] = hasPhp
  ? ['php', [harness]]
  : ['docker', ['run', '--rm', '-v', `${appDir}../:/a:ro`, '-w', '/a/projecthub', 'php:8.3-cli-alpine', 'php', harness]];
const actual = JSON.parse(execFileSync(cmd, args, { cwd: appDir, encoding: 'utf8' }));
const expected = JSON.parse(fs.readFileSync(new URL('fixtures/calendar-links.expected.json', import.meta.url), 'utf8'));
const inputs = JSON.parse(fs.readFileSync(new URL('fixtures/calendar-links.inputs.json', import.meta.url), 'utf8'));
const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const indexOf = (r) => inputs.rrules.findIndex((x) => JSON.stringify(x) === JSON.stringify(r));

for (const name of Object.keys(expected.events)) {
  for (const kind of ['google', 'outlookLive', 'office365', 'ics']) {
    test(`PHP ${kind} for "${name}" matches the TypeScript builder`, () => {
      assert.equal(actual.events[name][kind], expected.events[name][kind]);
    });
  }
}

test('PHP recurrence rules match, including the 1 and 99 boundaries', () => {
  assert.deepEqual(actual.rrules, expected.rrules);
  assert.ok(actual.rrules.includes('FREQ=DAILY;INTERVAL=1'));
  assert.ok(actual.rrules.includes('FREQ=WEEKLY;INTERVAL=99'));
});

test('PHP rejects 0, 100, a missing or fractional interval, a bad or wrong-case unit and unknown names', () => {
  for (const r of [
    { recurrence: 'custom', interval: 0, unit: 'days' },
    { recurrence: 'custom', interval: 100, unit: 'days' },
    { recurrence: 'custom', interval: 2, unit: 'months' },
    { recurrence: 'custom', interval: 2, unit: 'DAYS' },
    { recurrence: 'custom', interval: 1.5, unit: 'days' },
    { recurrence: 'custom', unit: 'days' },
    { recurrence: 'yearly' },
  ]) {
    const i = indexOf(r);
    assert.ok(i >= 0, `fixture has ${JSON.stringify(r)}`);
    assert.equal(actual.rrules[i], null, JSON.stringify(r));
    assert.equal(actual.rruleThrows[i], true, `${JSON.stringify(r)} must be a 400`);
  }
  // Empty / null means "does not repeat": no rule, no error.
  for (const r of [{ recurrence: '' }, { recurrence: null }]) {
    assert.equal(actual.rrules[indexOf(r)], null);
    assert.equal(actual.rruleThrows[indexOf(r)], false);
  }
});

test('PHP recurrence descriptions match', () => {
  assert.deepEqual(actual.descriptions, expected.descriptions);
});

test('the Talk build ships the same calendarLinks.ts as the frontend', () => {
  assert.equal(
    read('../../spreed-project-chat/overlay/src/utils/calendarLinks.ts'),
    read('../../../src/utils/calendarLinks.ts'),
  );
});
