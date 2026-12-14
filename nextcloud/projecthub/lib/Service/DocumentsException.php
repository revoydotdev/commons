<?php

declare(strict_types=1);

namespace OCA\ProjectHub\Service;

/** Typed failure from DocumentsService; the controller maps `$code` to an HTTP status. */
class DocumentsException extends \RuntimeException {
    public function __construct(public readonly string $errorCode, string $message = '') {
        parent::__construct($message !== '' ? $message : $errorCode);
    }
}
