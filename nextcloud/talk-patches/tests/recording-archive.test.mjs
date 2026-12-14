import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const archive = read('../patches/0015-recording-central-archive.patch');
const consent = read('../patches/0014-recording-consent-disclosure.patch');

test('automatic recording starts only for saved opt-in rooms, as audio', () => {
  assert.match(archive, /CallStartedEvent::class, AutoRecordingListener::class/);
  assert.match(archive, /recording\.room\./);
  assert.match(archive, /Room::RECORDING_AUDIO/);
  assert.match(archive, /CONSENT_REQUIRED_YES/);
});

test('manual recording is server-gated to admins and opted-in rooms', () => {
  assert.match(archive, /isInGroup\(\$this->userId, 'proj-superadmin'\)/);
  assert.match(archive, /\$status !== Room::RECORDING_AUDIO/);
  assert.match(archive, /\(\$settings\['record'\] \?\? false\) !== true/);
  assert.match(archive, /getRecordingConsent\(\) !== RecordingService::CONSENT_REQUIRED_YES/);
});

test('recordings use the central archive and are shared into Talk without copying', () => {
  assert.match(archive, /recording_archive_owner/);
  assert.match(archive, /Admin\/Meeting Recordings/);
  assert.match(archive, /America\/New_York/);
  assert.match(archive, /IShare::TYPE_ROOM/);
  assert.match(archive, /getUserFolder\(\$this->getArchiveOwner\(\)\)/);
  assert.match(archive, /\$archiveFolder->getById\(\$recordingFileId\)/);
  assert.match(archive, /recordingFolder->getId\(\) !== \$archiveFolder->getId\(\)/);
});

test('transcript storage honors the per-group opt-in and never schedules summaries', () => {
  assert.match(archive, /recording\.room\.' \. \$roomToken/);
  assert.match(archive, /\(\$roomSettings\['transcribe'\] \?\? false\) === true/);
  assert.match(archive, /\$shouldSummarize = false/);
});

test('the pre-join consent copy discloses audio and transcription', () => {
  assert.match(consent, /We’re recording the audio so our members can listen later/);
  assert.match(consent, /transcript may also be created/);
  assert.match(consent, /I accept and want to join the call/);
});

test('A: a failed auto-start is announced in the room, not only logged', () => {
  assert.match(archive, /announceFailure\(\$room\)/);
  assert.match(archive, /'message' => 'recording_failed'/);
  assert.match(archive, /chatManager->addSystemMessage/);
  assert.match(archive, /public function getArchiveFolder\(\): Folder/);
});

test('D: a new session clears the old end marker and stale ends are ignored', () => {
  assert.match(archive, /deleteAppValue\('spreed', 'recording_end_' \. \$room->getToken\(\)\)/);
  assert.match(archive, /\$end = \$end >= \$start \? \$end :/);
});

const shareAdminOnly = fs.readFileSync(new URL('../patches/0018-recording-share-admin-only.patch', import.meta.url), 'utf8');

test('0018: sharing an archived recording into a chat is admin-only and scoped to the archive', () => {
  assert.match(shareAdminOnly, /'error' => 'admin_only'/);
  assert.match(shareAdminOnly, /isAdmin\(\$this->userId\)/);
  assert.match(shareAdminOnly, /isInGroup\(\$this->userId, 'proj-superadmin'\)/);
  assert.match(shareAdminOnly, /\+.*\$this->getArchiveFolder\(\)->getById\(\$fileId\)/);
  assert.match(shareAdminOnly, /-.*getUserFolder\(\$this->getArchiveOwner\(\)\)/);
});

test('0018: stored-file notifications go to a global admin, never to a chair who cannot open the archive', () => {
  assert.match(shareAdminOnly, /function archiveNotificationRecipients\(Participant \$participant\): array/);
  assert.match(shareAdminOnly, /getUsers\(\)/);
  assert.match(shareAdminOnly, /foreach \(\$this->archiveNotificationRecipients\(\$participant\) as \$uid\)/);
});
