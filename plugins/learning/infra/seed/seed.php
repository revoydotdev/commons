<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright SL Revoy / Commons contributors
//
// Seeds one synthetic demo course (invented content, no media) that exercises:
//   - public guest preview (guest enrolment on, so a visitor can read the page);
//   - enrolled activity (self enrolment on; a forum and an assignment need an account);
//   - activity completion (viewing the page, and a graded assignment, complete it).
// Idempotent: reruns refresh course settings and reuse existing modules.
//
//   docker compose exec -T -u www-data web php /var/www/html/commons-seed/seed.php
define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once($CFG->libdir . '/clilib.php');
require_once($CFG->dirroot . '/course/lib.php');
require_once($CFG->dirroot . '/course/modlib.php');
require_once($CFG->dirroot . '/mod/page/lib.php');

[$options] = cli_get_params(['help' => false], ['h' => 'help']);
if ($options['help']) {
    cli_writeln("Seeds one synthetic demo course.\nUsage: php seed.php");
    exit(0);
}

$category = $DB->get_record('course_categories', ['idnumber' => 'commons-demo']);
if (!$category) {
    $category = core_course_category::create(['name' => 'Demo courses', 'idnumber' => 'commons-demo', 'parent' => 0,
        'description' => '<p>Synthetic content for trying the platform. Delete this category when you have your own courses.</p>',
        'descriptionformat' => FORMAT_HTML]);
    $category = $DB->get_record('course_categories', ['idnumber' => 'commons-demo'], '*', MUST_EXIST);
}

function commons_module(stdClass $course, string $module, string $key, string $name, string $intro, array $extra = []): void {
    global $DB;
    $moduleid = $DB->get_field('modules', 'id', ['name' => $module], MUST_EXIST);
    $exists = $DB->get_record_sql("SELECT cm.id FROM {course_modules} cm JOIN {modules} m ON m.id=cm.module
        WHERE cm.course=? AND m.name=? AND cm.idnumber=?", [$course->id, $module, $key]);
    if ($exists) {
        return;
    }
    $info = (object)[
        'course' => $course->id, 'module' => $moduleid, 'modulename' => $module, 'section' => 1,
        'name' => $name, 'intro' => $intro, 'introformat' => FORMAT_HTML, 'visible' => 1,
        'cmidnumber' => $key, 'groupmode' => NOGROUPS, 'groupingid' => 0, 'availability' => null,
        'completion' => COMPLETION_TRACKING_NONE,
    ];
    foreach ($extra as $field => $value) {
        $info->{$field} = $value;
    }
    add_moduleinfo($info, $course);
}

$summary = '<p>A short invented course for trying guest preview, enrolment and progress tracking.</p>';
$record = $DB->get_record('course', ['shortname' => 'demo-primary-sources']);
$data = (object)[
    'category' => $category->id, 'fullname' => 'Demo: reading a primary source',
    'shortname' => 'demo-primary-sources', 'idnumber' => 'demo-primary-sources',
    'summary' => $summary, 'summaryformat' => FORMAT_HTML, 'format' => 'topics', 'numsections' => 1,
    'visible' => 1, 'showgrades' => 1, 'newsitems' => 0, 'enablecompletion' => 1, 'startdate' => time(),
];
if ($record) {
    $data->id = $record->id;
    update_course($data);
    $course = get_course($record->id);
} else {
    $course = create_course($data);
}

$intro0 = $DB->get_record('course_sections', ['course' => $course->id, 'section' => 0], '*', MUST_EXIST);
course_update_section($course, $intro0, ['summary' =>
    '<div class="pl-intro"><p class="pl-kicker">Demo course</p><h2>Reading a primary source</h2>' .
    '<p><strong>Public preview:</strong> anyone can read the lesson. <strong>Enrolled:</strong> join the discussion and submit the exercise; progress is saved.</p></div>',
    'summaryformat' => FORMAT_HTML]);

// Guest preview and self enrolment on for this course.
foreach (['guest', 'self'] as $name) {
    $plugin = enrol_get_plugin($name);
    $instance = $DB->get_record('enrol', ['courseid' => $course->id, 'enrol' => $name]);
    if (!$instance && $plugin) {
        $plugin->add_instance($course);
        $instance = $DB->get_record('enrol', ['courseid' => $course->id, 'enrol' => $name]);
    }
    if ($plugin && $instance && (int)$instance->status !== ENROL_INSTANCE_ENABLED) {
        $plugin->update_status($instance, ENROL_INSTANCE_ENABLED);
    }
}

$lesson = '<h3>What a primary source is</h3><p>A primary source is a record made at the time, by someone who was there: ' .
    'a letter, a ledger, a photograph, a meeting minute. A later summary of it is a secondary source.</p>' .
    '<h3>Three questions to ask</h3><ol><li>Who made it, and for whom?</li><li>What does it show, as opposed to what do we infer?</li>' .
    '<li>What would you need to check it against?</li></ol>' .
    '<details><summary>A worked example</summary><p>A shift roster lists names and hours. It shows who was scheduled. ' .
    'It does not show who actually worked, or why a name is missing.</p></details>';
commons_module($course, 'page', 'demo-lesson', 'Lesson: three questions', $lesson, [
    'content' => $lesson, 'contentformat' => FORMAT_HTML, 'display' => 5, 'printheading' => 1, 'printintro' => 0,
    'completion' => COMPLETION_TRACKING_AUTOMATIC, 'completionview' => 1,
]);
commons_module($course, 'forum', 'demo-discussion', 'Discussion: pick a source',
    '<p>Choose a document from your own work and say, in two sentences, what it shows and what it does not.</p>', [
    'type' => 'general', 'assessed' => 0, 'forcesubscribe' => 0, 'trackingtype' => FORUM_TRACKING_OPTIONAL,
    'maxattachments' => 0, 'maxbytes' => 0, 'lockdiscussionafter' => 0,
]);
commons_module($course, 'assign', 'demo-exercise', 'Exercise: answer the three questions',
    '<p>Pick one source and answer the three questions in 100 to 200 words.</p>', [
    'submissiondrafts' => 0, 'requiresubmissionstatement' => 0, 'sendnotifications' => 0,
    'sendlatenotifications' => 0, 'duedate' => 0, 'cutoffdate' => 0, 'gradingduedate' => 0,
    'allowsubmissionsfromdate' => 0, 'teamsubmission' => 0, 'requireallteammemberssubmit' => 0,
    'blindmarking' => 0, 'markingworkflow' => 0, 'markingallocation' => 0, 'grade' => 3,
    'assignsubmission_onlinetext_enabled' => 1, 'assignsubmission_file_enabled' => 0,
    'assignfeedback_comments_enabled' => 1, 'completion' => COMPLETION_TRACKING_AUTOMATIC,
    'completionusegrade' => 1, 'completionexpected' => 0,
]);
rebuild_course_cache($course->id, true);
cli_writeln("Seeded {$course->shortname}");
