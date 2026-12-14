<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Email preference rules for project notifications (docs/plans/project-notifications-spec.md §2).
 * Pure; no Nextcloud dependencies.
 *
 * Stored as IConfig user values in app `projecthub`. Only explicit choices are stored:
 *   email.<collectiveId>   'immediate' | 'digest' | 'mentions' | 'off'  (absent = follow the tier default)
 *   email.global           'on' | 'off'   (default on)
 *   email.personal_now     '1' | '0'      (default 1)
 *
 * Effective level = off when email.global is off or the person is not in the project,
 * otherwise max(floor(tier), override ?? default(tier)). An override below the floor is kept
 * and clamped, so it comes back unclamped when the floor drops (demotion).
 */
final class EmailPreferencePolicy {

    public const IMMEDIATE = 'immediate';
    public const DIGEST = 'digest';
    public const MENTIONS = 'mentions';
    public const OFF = 'off';

    /** Ascending: each level sends less than the next. */
    public const LEVELS = [self::OFF, self::MENTIONS, self::DIGEST, self::IMMEDIATE];

    public const TIER_ADMIN = WorkingGroupRolePolicy::TIER_ADMIN;
    public const TIER_CHAIR = WorkingGroupRolePolicy::TIER_CHAIR;
    public const TIER_ACTIVE = WorkingGroupRolePolicy::TIER_ACTIVE;
    public const TIER_OBSERVER = WorkingGroupRolePolicy::TIER_OBSERVER;
    /** Not in the project at all: nothing is ever sent. */
    public const TIER_NONE = 'none';
    public const TIERS = [self::TIER_ADMIN, self::TIER_CHAIR, self::TIER_ACTIVE, self::TIER_OBSERVER, self::TIER_NONE];

    public const CHANNEL_BOARD = 'board';
    public const CHANNELS = [self::CHANNEL_BOARD, 'chat', 'tasks', 'calendar', 'files'];

    public const KEY_GLOBAL = 'email.global';
    public const KEY_PERSONAL_NOW = 'email.personal_now';

    /** App config `projecthub email_mode`. Anything unknown reads as off. */
    public const MODES = ['off', 'dryrun', 'pilot', 'on'];

    public static function key(int $collectiveId): string {
        return 'email.' . $collectiveId;
    }

    /** A stored or submitted level, or null for anything unknown (= no override). */
    public static function parseLevel(?string $raw): ?string {
        $raw = strtolower(trim((string)$raw));
        return in_array($raw, self::LEVELS, true) ? $raw : null;
    }

    public static function rank(string $level): int {
        $i = array_search($level, self::LEVELS, true);
        return $i === false ? 0 : (int)$i;
    }

    private static function max(string $a, string $b): string {
        return self::rank($a) >= self::rank($b) ? $a : $b;
    }

    /**
     * An admin's tier in a project is 'admin'; $baseTier is what they would be without
     * admin rights ('chair' | 'active' | 'observer' | 'none'). Since 2026-12-08 the global
     * admins count as active in every group (owner), so they get every channel immediately
     * everywhere, whatever their base tier. $baseTier is kept for callers and the UI.
     */
    public static function defaultFor(string $tier, string $channel = self::CHANNEL_BOARD, string $baseTier = self::TIER_OBSERVER): string {
        return match ($tier) {
            self::TIER_CHAIR, self::TIER_ACTIVE => self::IMMEDIATE,
            self::TIER_OBSERVER => self::DIGEST,
            self::TIER_ADMIN => self::IMMEDIATE,
            default => self::OFF,
        };
    }

    /** Lowest level a person may choose: active members and chairs cannot go below the daily summary (owner Q1). */
    public static function floorFor(string $tier): string {
        return in_array($tier, [self::TIER_CHAIR, self::TIER_ACTIVE], true) ? self::DIGEST : self::OFF;
    }

    /** @return list<string> the levels a person may pick, ascending */
    public static function allowedLevels(string $tier): array {
        if (!in_array($tier, self::TIERS, true) || $tier === self::TIER_NONE) {
            return [];
        }
        $floor = self::rank(self::floorFor($tier));
        return array_values(array_filter(self::LEVELS, static fn (string $l): bool => self::rank($l) >= $floor));
    }

    /**
     * The effective email level (spec §2.5). The signature is the spec's, plus the admin base tier.
     */
    public static function effective(string $tier, ?string $override, string $channel, bool $globalOff, string $baseTier = self::TIER_OBSERVER): string {
        if ($globalOff || !in_array($tier, self::TIERS, true) || $tier === self::TIER_NONE) {
            return self::OFF;
        }
        $chosen = self::parseLevel($override) ?? self::defaultFor($tier, $channel, $baseTier);
        return self::max(self::floorFor($tier), $chosen);
    }

    /**
     * Why the effective level is what it is: 'default' (no override), 'choice' (override applies
     * as stored) or 'clamped' (override is below this tier's floor).
     */
    public static function source(string $tier, ?string $override): string {
        $o = self::parseLevel($override);
        if ($o === null) {
            return 'default';
        }
        return self::rank($o) < self::rank(self::floorFor($tier)) ? 'clamped' : 'choice';
    }

    /**
     * Everything the settings UI needs for one project.
     *
     * @return array{level:string,default:string,floor:string,source:string,override:?string,allowed:list<string>,tier:string}
     */
    public static function describe(string $tier, ?string $override, bool $globalOff, string $baseTier = self::TIER_OBSERVER): array {
        return [
            'level' => self::effective($tier, $override, self::CHANNEL_BOARD, $globalOff, $baseTier),
            'default' => self::defaultFor($tier, self::CHANNEL_BOARD, $baseTier),
            'floor' => self::floorFor($tier),
            'source' => self::source($tier, $override),
            'override' => self::parseLevel($override),
            'allowed' => self::allowedLevels($tier),
            'tier' => in_array($tier, self::TIERS, true) ? $tier : self::TIER_NONE,
        ];
    }

    /** email.global: only an explicit 'off' turns email off. */
    public static function isGlobalOff(?string $raw): bool {
        return strtolower(trim((string)$raw)) === 'off';
    }

    /** email.personal_now: on unless explicitly '0' (owner Q2). */
    public static function personalNow(?string $raw): bool {
        return trim((string)$raw) !== '0';
    }

    /**
     * Validate the email part of a per-project update. 'default' means "delete my override".
     * Returns [value|null, error|null]; value null with no error means the key was absent.
     *
     * @return array{0: ?string, 1: ?string}
     */
    public static function validateLevel(array $body): array {
        if (!array_key_exists('email', $body)) {
            return [null, null];
        }
        $v = $body['email'];
        if (!is_string($v) || ($v !== 'default' && !in_array($v, self::LEVELS, true))) {
            return [null, 'invalid_email'];
        }
        return [$v, null];
    }

    /** A single-project change may not pick a level below the floor; the UI never offers one. */
    public static function belowFloor(string $tier, string $level): bool {
        return self::parseLevel($level) !== null && self::rank($level) < self::rank(self::floorFor($tier));
    }

    /**
     * Validate a person-wide settings change: global ('on'|'off'), personalNow (bool),
     * nativeMail ('off' = stop Nextcloud's own notification mail). Only supplied keys are returned.
     *
     * @return array{0: array{global?:string, personalNow?:bool, nativeMail?:string}, 1: ?string}
     */
    public static function validateSettings(array $body): array {
        $out = [];
        if (array_key_exists('global', $body)) {
            if (!in_array($body['global'], ['on', 'off'], true)) {
                return [[], 'invalid_global'];
            }
            $out['global'] = $body['global'];
        }
        if (array_key_exists('personalNow', $body)) {
            if (!is_bool($body['personalNow'])) {
                return [[], 'invalid_personal_now'];
            }
            $out['personalNow'] = $body['personalNow'];
        }
        if (array_key_exists('nativeMail', $body)) {
            if ($body['nativeMail'] !== 'off') {
                return [[], 'invalid_native_mail'];
            }
            $out['nativeMail'] = 'off';
        }
        return [$out, null];
    }

    public static function parseMode(?string $raw): string {
        $raw = strtolower(trim((string)$raw));
        return in_array($raw, self::MODES, true) ? $raw : 'off';
    }

    /**
     * Whether a person sees the email settings: everyone at 'on', the pilot uids at
     * 'dryrun'/'pilot', nobody at 'off' (spec §6 slice 1 rollout).
     *
     * @param list<string> $pilotUids
     */
    public static function uiEnabled(string $mode, ?string $uid, array $pilotUids): bool {
        return match (self::parseMode($mode)) {
            'on' => true,
            'dryrun', 'pilot' => $uid !== null && in_array($uid, $pilotUids, true),
            default => false,
        };
    }

    /** The home page's "New: one daily summary" prompt appears only once email is on for everyone. */
    public static function introV2Enabled(string $mode): bool {
        return self::parseMode($mode) === 'on';
    }

    /**
     * The home page's notification prompt: 0 = none, 1 = the in-app prompt, 2 = the email
     * prompt. Once email is on, v2 replaces v1 whatever v1's state (everyone sees it once,
     * including those who dismissed v1); before that, v1 keeps its old rule.
     */
    public static function introVersion(bool $hasGroups, string $emailMode, string $v1Seen, string $v2Seen): int {
        if (!$hasGroups) {
            return 0;
        }
        if (self::introV2Enabled($emailMode)) {
            return $v2Seen === '1' ? 0 : 2;
        }
        return $v1Seen === '1' ? 0 : 1;
    }

    /** @return list<string> */
    public static function parseUidList(?string $raw): array {
        $out = [];
        foreach (preg_split('/[\s,]+/', (string)$raw) ?: [] as $u) {
            if ($u !== '') {
                $out[$u] = $u;
            }
        }
        return array_values($out);
    }
}
