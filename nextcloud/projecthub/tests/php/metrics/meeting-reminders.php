<?php
// php.jobs.meetingReminders: one MeetingReminders run over 50 tracked Talk meetings (one per project).
// The calendar objects carry no iCalendar data, so each meeting takes the "object is gone" path
// (forget) instead of parsing with Sabre, which is not installed where these metrics run. The
// per-meeting calendar object read is the part this measures: it is the query that a batched read
// would replace.
declare(strict_types=1);

require_once __DIR__ . '/../metrics-harness/fake-nc.php';
require_once __DIR__ . '/../../../lib/Meeting/MeetingReminderService.php';

\Harness\Data::seed(50);
\Harness\Data::$tables['projecthub_meetings'] = [];
\Harness\Data::$tables['calendarobjects'] = [];
for ($i = 1; $i <= 50; $i++) {
    \Harness\Data::$tables['projecthub_meetings'][] = ['id' => $i, 'calendar_id' => 1000 + $i, 'object_uri' => "meeting$i.ics", 'created_at' => 1000];
    \Harness\Data::$tables['calendarobjects'][] = ['calendarid' => 1000 + $i, 'uri' => "meeting$i.ics", 'calendartype' => 0, 'deleted_at' => null, 'calendardata' => null];
}

$appConfig = new class implements \OCP\IAppConfig {
    public function getValueString(string $app, string $key, string $default = ''): string {
        return $default;
    }
};
$service = new \OCA\ProjectHub\Meeting\MeetingReminderService(
    new \Harness\Db(),
    new class implements \OCP\IUserManager {},
    new \Harness\Config([]),
    $appConfig,
    new \Harness\Url(),
    new class implements \OCP\Mail\IMailer {},
    new class implements \OCP\Notification\IManager {},
    new \Harness\Log(),
);

$GLOBALS['H'] = ['db' => 0, 'config' => 0, 'service' => 0];
$sent = $service->run(2000);
if ($sent !== 0) {
    fwrite(STDERR, "expected no reminders, got $sent\n");
    exit(1);
}
echo 'METRIC php.jobs.meetingReminders ' . \Harness\calls() . "\n";
