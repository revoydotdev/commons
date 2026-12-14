<?php
// Pure check of MembersService::participationResult (no Nextcloud). Prints JSON.
// Driven by tests/participation.test.mjs under php or docker php:8.3-cli-alpine.
declare(strict_types=1);

require_once __DIR__ . '/../../lib/Service/GlobalAdmins.php';
require __DIR__ . '/../../lib/Service/MembersException.php';
require __DIR__ . '/../../lib/Service/MembersService.php';

use OCA\ProjectHub\Service\MembersException;
use OCA\ProjectHub\Service\MembersService;

$run = static function (int $status, mixed $data): array {
    try {
        return ['ok' => MembersService::participationResult($status, $data)];
    } catch (MembersException $e) {
        return ['error' => $e->getMessage(), 'code' => $e->getCode()];
    }
};

echo json_encode([
    'ok' => $run(200, ['success' => true, 'status' => 'pending', 'created' => true]),
    'chair' => $run(409, ['success' => false, 'code' => 'CHAIR_CANNOT_STEP_BACK', 'message' => "Chairs can't step back from here. Ask an admin to change your role."]),
    'secret' => $run(401, ['success' => false, 'message' => 'Unauthorized.']),
    'server' => $run(500, ['success' => false, 'message' => 'Internal error.']),
    'garbage' => $run(200, null),
]);
