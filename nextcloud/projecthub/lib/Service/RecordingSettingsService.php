<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

use OCP\IConfig;
use OCP\IGroupManager;

/**
 * Per-group recording preferences shown by Talk's Recording button (Talk patch 0013):
 * "record automatically" and "transcribe automatically". Only global admins and the group's
 * chairs (members of chair-<slug>, see WorkingGroupRolePolicy) may see or change them.
 * Recording is on by default (Talk patch 0026) and only global admins may turn it off; rooms that
 * belong to no project (event rooms, public rooms) are managed by global admins only.
 *
 * This stores the preference. Talk starts a recording only through a configured recording
 * backend. Recording is notice-based (Zoom-style, since 2026-11-30): every participant sees a
 * "Recording is on/off" notice (Talk patch 0019) and nobody is asked for pre-join consent, so the
 * room's Talk consent flag is kept at "not required" and settings may change during a call.
 *
 * app config `recording.<collectiveId>` = {"record":bool,"transcribe":bool}.
 * app config `recording.room.<talkToken>` mirrors the same value for Talk's event listener.
 *
 * Deploy prerequisites (checked before anything can be enabled, see prerequisiteProblem()):
 * spreed `recording_archive_owner` + a writable `Admin/Meeting Recordings` folder for that user
 * (Talk patch 0015), and for transcription spreed
 * `call_recording_transcription` = yes. This class never writes those Talk settings.
 */
class RecordingSettingsService {
    public const KEY = 'recording.';

    public function __construct(
        private PublicRoomService $rooms,
        private ResourceResolver $resolver,
        private GroupAdminService $admin,
        private IGroupManager $groups,
        private IConfig $config,
    ) {
    }

    /**
     * Pure: the stored JSON as two booleans. Recording is on by default (since 2026-11-30, Talk patch
     * 0026): only an explicit `"record": false`, which only global admins can save, turns it off.
     * Transcription stays opt-in.
     */
    public static function parse(string $json): array {
        $d = json_decode($json, true);
        return [
            'record' => !is_array($d) || ($d['record'] ?? true) !== false,
            'transcribe' => is_array($d) && ($d['transcribe'] ?? false) === true,
        ];
    }

    /**
     * Pure: canonical stored JSON for a possibly old-shape value (no `group` key, transcribe without
     * record). Null when $json is not a readable object at all.
     */
    public static function normalize(string $json, string $groupName): ?string {
        $d = json_decode($json, true);
        if (!is_array($d)) {
            return null;
        }
        $transcribe = ($d['transcribe'] ?? false) === true;
        $record = (($d['record'] ?? false) === true) || $transcribe;
        $group = is_string($d['group'] ?? null) && $d['group'] !== '' ? $d['group'] : $groupName;
        return json_encode(['record' => $record, 'transcribe' => $transcribe, 'group' => $group], JSON_THROW_ON_ERROR);
    }

    /**
     * Make `recording.room.<token>` agree with `recording.<collectiveId>` (idempotent). Old settings were
     * saved before the room mirror existed, and Talk's auto-record listener only reads the mirror.
     * Returns true when a write happened.
     */
    public function backfillMirror(int $collectiveId, string $groupName, string $token): bool {
        if ($token === '') {
            return false;
        }
        $stored = $this->config->getAppValue('projecthub', self::KEY . $collectiveId, '');
        $canonical = self::normalize($stored, $groupName);
        if ($canonical === null) {
            return false;
        }
        if ($this->config->getAppValue('projecthub', self::KEY . 'room.' . $token, '') === $canonical) {
            return false;
        }
        $this->config->setAppValue('projecthub', self::KEY . $collectiveId, $canonical);
        $this->config->setAppValue('projecthub', self::KEY . 'room.' . $token, $canonical);
        return true;
    }

    /**
     * Why recording cannot be enabled on this server, or null when it can. The archive check calls
     * Talk's own RecordingService::getArchiveFolder() (patch 0015) so both sides share one definition
     * of "usable".
     */
    public function prerequisiteProblem(): ?string {
        $owner = $this->config->getAppValue('spreed', 'recording_archive_owner', '');
        if ($owner === '') {
            return 'Recording is not set up on this server: the recording archive owner is not configured. Ask a server admin.';
        }
        try {
            $recordings = \OC::$server->get(\OCA\Talk\Service\RecordingService::class);
        } catch (\Throwable) {
            return 'Talk is unavailable, so recording cannot be enabled right now.';
        }
        if (!method_exists($recordings, 'getArchiveFolder')) {
            return 'Recording is not set up on this server: the Talk recording archive update is not installed. Ask a server admin.';
        }
        try {
            $recordings->getArchiveFolder();
        } catch (\Throwable) {
            return 'Recording is not set up on this server: the "Admin/Meeting Recordings" archive folder is missing or not writable for the archive owner. Ask a server admin.';
        }
        return null;
    }

    public function transcriptionProblem(): ?string {
        if ($this->config->getAppValue('spreed', 'call_recording_transcription', 'no') !== 'yes') {
            return 'Transcription is not enabled on this server (Talk call recording transcription is off). Ask a server admin.';
        }
        return null;
    }

    /** @return array{canManage:bool, canTurnOff?:bool, record:bool, transcribe:bool, problem?:?string, transcribeProblem?:?string} */
    public function status(string $uid, string $token): array {
        $isAdmin = $this->admin->isAdmin($uid);
        $project = $this->rooms->projectForRoom($uid, $token);
        if ($project === null) {
            // Rooms outside a project (event rooms, a group's public room): global admins only.
            if (!$isAdmin || $this->talkRoom($token) === null) {
                return ['canManage' => false, 'record' => false, 'transcribe' => false];
            }
            return ['canManage' => true, 'canTurnOff' => true]
                + self::parse($this->config->getAppValue('projecthub', self::KEY . 'room.' . $token, ''))
                + ['problem' => $this->prerequisiteProblem(), 'transcribeProblem' => $this->transcriptionProblem()];
        }
        if (!$this->mayManage($uid, $project['id'])) {
            return ['canManage' => false, 'record' => false, 'transcribe' => false];
        }
        // Lazy repair for settings saved before the room mirror existed.
        $this->backfillMirror((int)$project['id'], (string)$project['name'], $token);
        return ['canManage' => true, 'canTurnOff' => $isAdmin]
            + self::parse($this->config->getAppValue('projecthub', self::KEY . $project['id'], ''))
            + ['problem' => $this->prerequisiteProblem(), 'transcribeProblem' => $this->transcriptionProblem()];
    }

    /** @return array{canManage:bool, record:bool, transcribe:bool} */
    public function save(string $uid, string $token, bool $record, bool $transcribe): array {
        $isAdmin = $this->admin->isAdmin($uid);
        $project = $this->rooms->projectForRoom($uid, $token);
        if ($project === null ? !$isAdmin : !$this->mayManage($uid, $project['id'])) {
            throw new GroupAdminException('admins and working group chairs only');
        }

        // Transcription needs a recording, so never persist an impossible combination.
        $record = $record || $transcribe;
        // Recording is on by default; switching it off is reserved to global admins.
        if (!$record && !$isAdmin) {
            throw new GroupAdminException('Only global admins can turn recording off.');
        }
        if ($record) {
            // Turning things off is always allowed; turning them on needs a working archive.
            $problem = $this->prerequisiteProblem() ?? ($transcribe ? $this->transcriptionProblem() : null);
            if ($problem !== null) {
                throw new GroupAdminException($problem, 409);
            }
        }
        $room = $this->talkRoom($token);
        if ($room === null) {
            throw new GroupAdminException('Talk room is unavailable; recording settings were not changed', 409);
        }
        $settings = [
            'record' => $record,
            'transcribe' => $transcribe,
            'group' => $project !== null ? (string)$project['name'] : $room->getName(),
        ];
        $json = json_encode($settings, JSON_THROW_ON_ERROR);
        // Notice-based recording: clear a leftover "consent required" flag so nobody gets a pre-join
        // prompt. Talk refuses to change it during a call; the next save outside a call clears it.
        if ($room->getRecordingConsent() !== \OCA\Talk\Service\RecordingService::CONSENT_REQUIRED_NO
            && !($room->getActiveSince() instanceof \DateTimeInterface)) {
            try {
                \OC::$server->get(\OCA\Talk\Service\RoomService::class)->setRecordingConsent(
                    $room,
                    \OCA\Talk\Service\RecordingService::CONSENT_REQUIRED_NO,
                );
            } catch (\Throwable) {
                // not fatal: the server no longer requires consent to record
            }
        }

        if ($project !== null) {
            $this->config->setAppValue('projecthub', self::KEY . $project['id'], $json);
        }
        $this->config->setAppValue('projecthub', self::KEY . 'room.' . $token, $json);
        return ['canManage' => true, 'canTurnOff' => $isAdmin, 'record' => $record, 'transcribe' => $transcribe];
    }

    /** The Talk room for a token, or null when Talk is unavailable or the room does not exist. */
    private function talkRoom(string $token): ?\OCA\Talk\Room {
        if ($token === '' || strlen($token) > 64) {
            return null;
        }
        try {
            return \OC::$server->get(\OCA\Talk\Manager::class)->getRoomByToken($token);
        } catch (\Throwable) {
            return null;
        }
    }

    private function mayManage(string $uid, int $collectiveId): bool {
        if ($this->admin->isAdmin($uid)) {
            return true;
        }
        $chair = WorkingGroupRolePolicy::chairGroup(MembersService::pickGroup($this->resolver->groupsFor($collectiveId)));
        return $chair !== null && $this->groups->isInGroup($uid, $chair);
    }
}
