<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/** A Message Board failure the controller maps straight to an HTTP status. */
class BoardException extends \RuntimeException {
    public function __construct(public readonly string $errorCode, public readonly int $status) {
        parent::__construct($errorCode);
    }
}
