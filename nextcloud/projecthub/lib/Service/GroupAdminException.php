<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/** A Manage-groups action failed in a way the caller can show; code is the HTTP status, message the reason. */
class GroupAdminException extends \RuntimeException {
}
