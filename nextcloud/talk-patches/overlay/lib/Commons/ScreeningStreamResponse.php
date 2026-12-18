<?php

declare(strict_types=1);

/**
 * Commons screening backend (patch 0064): streams a byte range of an open resource (a Nextcloud file
 * handle or the screening service's preview body) without loading it into memory.
 */

namespace OCA\Talk\Commons;

use OCP\AppFramework\Http;
use OCP\AppFramework\Http\ICallbackResponse;
use OCP\AppFramework\Http\IOutput;
use OCP\AppFramework\Http\Response;

/**
 * @template-extends Response<Http::STATUS_*, array<string, mixed>>
 */
final class ScreeningStreamResponse extends Response implements ICallbackResponse {
	private const CHUNK = 1048576;

	/**
	 * @param resource $handle readable stream positioned at the first byte to send
	 * @param ?int $length bytes to send; null = until EOF
	 */
	public function __construct(
		private $handle,
		private ?int $length,
		int $status = Http::STATUS_OK,
	) {
		parent::__construct($status);
	}

	public function callback(IOutput $output): void {
		if ($output->getHttpResponseCode() === Http::STATUS_NOT_MODIFIED) {
			return;
		}
		$left = $this->length;
		while (!feof($this->handle) && ($left === null || $left > 0)) {
			$chunk = fread($this->handle, $left === null ? self::CHUNK : min(self::CHUNK, $left));
			if ($chunk === false || $chunk === '') {
				break;
			}
			$output->setOutput($chunk);
			if ($left !== null) {
				$left -= strlen($chunk);
			}
			if (connection_aborted()) {
				break;
			}
		}
		fclose($this->handle);
	}
}
