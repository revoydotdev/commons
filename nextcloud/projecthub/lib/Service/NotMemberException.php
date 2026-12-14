<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/**
 * Thrown when the caller is not a member of the requested collective, or the
 * collective does not exist. Both cases are deliberately indistinguishable so
 * that callers cannot probe for collective ids.
 */
class NotMemberException extends \RuntimeException {
}
