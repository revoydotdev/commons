import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const svc = read('../lib/Service/RecordingSettingsService.php');

test('only admins and chairs may see or save, and both go through the same gate', () => {
  assert.match(svc, /admin->isAdmin\(\$uid\)/);
  assert.match(svc, /WorkingGroupRolePolicy::chairGroup\(/);
  assert.equal((svc.match(/mayManage\(/g) || []).length, 3); // definition + status + save
  assert.match(svc, /throw new GroupAdminException/);
});

test('routes and controller are wired', () => {
  const routes = read('../appinfo/routes.php');
  assert.match(routes, /recording#status.*\/api\/recording.*GET/);
  assert.match(routes, /recording#save.*\/api\/recording.*POST/);
  assert.match(read('../lib/Controller/RecordingController.php'), /#\[NoAdminRequired\]/);
});

test('saved room preferences drive automatic recording; recording is notice-based, never consent-gated', () => {
  assert.match(svc, /recording\.room\./);
  assert.match(svc, /setRecordingConsent\([\s\S]*?CONSENT_REQUIRED_NO/);
  assert.doesNotMatch(svc, /CONSENT_REQUIRED_YES/);
  assert.doesNotMatch(svc, /cannot change while the call is active/);
  assert.match(svc, /\$record = \$record \|\| \$transcribe/);
  assert.match(svc, /'group' => \$project !== null \? \(string\)\$project\['name'\] : \$room->getName\(\)/);
  assert.match(svc, /call_recording_transcription/);
});

test('A: enabling refuses with a 409 and a readable reason unless the archive is usable', () => {
  assert.match(svc, /recording_archive_owner/);
  assert.match(svc, /getArchiveFolder/); // one definition, owned by Talk patch 0015
  assert.match(svc, /new GroupAdminException\(\$problem, 409\)/);
  assert.match(svc, /Admin\/Meeting Recordings/);
  const save = svc.slice(svc.indexOf('public function save'));
  assert.ok(save.indexOf('prerequisiteProblem()') < save.indexOf('setRecordingConsent'), 'check before touching Talk');
  assert.match(svc, /'problem' => \$this->prerequisiteProblem\(\)/);
});

test('C: a chair toggle never writes global Talk config', () => {
  assert.doesNotMatch(svc, /setAppValue\('spreed'/);
  assert.doesNotMatch(svc, /getAppValue\('spreed', 'recording_consent'/);
  assert.match(svc, /getAppValue\('spreed', 'call_recording_transcription', 'no'\) !== 'yes'/);
  assert.match(svc, /\$transcribe \? \$this->transcriptionProblem\(\)/);
});

test('B: old-shape settings are mirrored by a repair step and lazily on status', () => {
  assert.match(svc, /public static function normalize/);
  assert.match(svc, /public function backfillMirror/);
  assert.match(svc, /\$this->backfillMirror\(/);
  const step = read('../lib/Migration/BackfillRecordingRoomMirror.php');
  assert.match(step, /implements IRepairStep/);
  assert.match(step, /recording\\\.\(\\d\+\)/);
  assert.match(step, /RecordingSettingsService::normalize/);
  assert.match(read('../appinfo/info.xml'), /<post-migration>\s*<step>OCA\\ProjectHub\\Migration\\BackfillRecordingRoomMirror<\/step>/);
});

test('the Recording button UI surfaces the server reason', () => {
  const btn = fs.readFileSync(new URL('../../spreed-project-chat/patches/0013-recording-button.patch', import.meta.url), 'utf8');
  assert.match(btn, /response\?\.data\?\.error/);
  assert.match(btn, /transcribeProblem/);
});

test('recording is on by default; only global admins can turn it off or manage rooms outside a project', () => {
  const parse = svc.slice(svc.indexOf('public static function parse'), svc.indexOf('public static function normalize'));
  assert.match(parse, /'record' => !is_array\(\$d\) \|\| \(\$d\['record'\] \?\? true\) !== false/);
  assert.match(parse, /'transcribe' => is_array\(\$d\) && \(\$d\['transcribe'\] \?\? false\) === true/);
  const save = svc.slice(svc.indexOf('public function save'));
  assert.match(save, /if \(!\$record && !\$isAdmin\) \{\s*throw new GroupAdminException\('Only global admins can turn recording off\.'\)/);
  assert.match(save, /\$project === null \? !\$isAdmin : !\$this->mayManage/);
  const status = svc.slice(svc.indexOf('public function status'), svc.indexOf('public function save'));
  assert.match(status, /if \(!\$isAdmin \|\| \$this->talkRoom\(\$token\) === null\)/);
  assert.match(status, /'canTurnOff' => \$isAdmin/);
});
