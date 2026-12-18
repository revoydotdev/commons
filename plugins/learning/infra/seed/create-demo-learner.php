<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
//
// Creates a non-personal local account for smoke-testing the enrolled path without LDAP.
// The password (20+ characters) is read from stdin so it stays out of the process list.
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once($CFG->dirroot . '/user/lib.php');

$password = trim((string)fgets(STDIN));
if (strlen($password) < 20) {
    fwrite(STDERR, "A strong password must be supplied on stdin.\n");
    exit(1);
}
$username = 'demo-learner';
$user = $DB->get_record('user', ['username' => $username, 'mnethostid' => $CFG->mnet_localhost_id]);
if (!$user) {
    $data = (object)[
        'auth' => 'manual', 'confirmed' => 1, 'username' => $username, 'password' => $password,
        'firstname' => 'Demo', 'lastname' => 'Learner', 'email' => 'demo-learner@invalid.example',
        'emailstop' => 1, 'mnethostid' => $CFG->mnet_localhost_id,
    ];
    $user = $DB->get_record('user', ['id' => user_create_user($data)], '*', MUST_EXIST);
}
$course = $DB->get_record('course', ['shortname' => 'demo-primary-sources'], '*', MUST_EXIST);
$manual = enrol_get_plugin('manual');
$instance = $DB->get_record('enrol', ['courseid' => $course->id, 'enrol' => 'manual']);
if ($manual && $instance && !$DB->record_exists('user_enrolments', ['enrolid' => $instance->id, 'userid' => $user->id])) {
    $manual->enrol_user($instance, $user->id, 5);
}
echo "demo-learner exists and is enrolled in the demo course.\n";
