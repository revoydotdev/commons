<?php
declare(strict_types=1);
namespace OCA\ProjectHub\Service;

interface EmailLevelProvider {
    public const IMMEDIATE = 'immediate';
    public const DIGEST = 'digest';
    public const OFF = 'off';
    /** Effective email level for one user in one project (collective id), after tier floors, clamps and the global switch. */
    public function effective(string $uid, int $collectiveId): string;
    /** True when the user has turned all group email off. */
    public function globalOff(string $uid): bool;
}
