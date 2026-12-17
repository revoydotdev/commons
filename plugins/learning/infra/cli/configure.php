<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright SL Revoy / Plinth contributors
//
// Applies Plinth's configuration to an installed Moodle from PLINTH_* environment. Idempotent;
// run by scripts/install.sh on every install and upgrade. Needs a Moodle that is already
// installed (admin/cli/install_database.php has run).
//
//   php configure.php               apply everything
//   php configure.php --token-only  apply nothing; print the web-service token and nothing else
//
// Written against Moodle 5.3's documented APIs and not run against a live site by the authors
// of this extraction: check the output of the first install (README, "What is and is not tested").

define('CLI_SCRIPT', true);
require('/var/www/html/config.php');
require_once($CFG->libdir . '/clilib.php');
require_once($CFG->libdir . '/filterlib.php');
require_once($CFG->libdir . '/externallib.php');
require_once($CFG->dirroot . '/webservice/lib.php');
require_once($CFG->dirroot . '/user/lib.php');

$tokenonly = in_array('--token-only', $argv, true);
$say = static function (string $m) use ($tokenonly): void {
    if (!$tokenonly) {
        fwrite(STDOUT, "configure: $m\n");
    }
};
$env = static function (string $k, string $default = ''): string {
    $v = getenv($k);
    return ($v === false || $v === '') ? $default : $v;
};

// ---- Web service for the learning-moodle plugin ---------------------------------------
$functions = [
    'core_webservice_get_site_info',
    'core_course_get_courses',
    'core_enrol_get_course_enrolment_methods',
    'core_user_get_users_by_field',
    'enrol_manual_enrol_users',
    'enrol_manual_unenrol_users',
    'core_enrol_get_users_courses',
    'core_completion_get_activities_completion_status',
    'core_completion_get_course_completion_status',
];
// Capabilities for the service role. Derived from the API documentation, not verified on a
// live site: if a call answers "accessexception", add the capability it names here.
$capabilities = [
    'webservice/rest:use', 'moodle/course:view', 'moodle/course:viewhiddencourses',
    'moodle/course:viewparticipants', 'moodle/course:enrolreview', 'moodle/user:viewdetails',
    'moodle/user:viewalldetails', 'enrol/manual:enrol', 'enrol/manual:unenrol',
    'report/progress:view', 'report/completion:view',
];

$configure_webservice = static function () use ($DB, $CFG, $functions, $capabilities, $say): string {
    $syscontext = context_system::instance();
    set_config('enablewebservices', 1);
    $protocols = array_filter(explode(',', (string)get_config('core', 'webserviceprotocols')));
    if (!in_array('rest', $protocols, true)) {
        $protocols[] = 'rest';
        set_config('webserviceprotocols', implode(',', $protocols));
    }

    $username = 'plinth-service';
    $user = $DB->get_record('user', ['username' => $username, 'mnethostid' => $CFG->mnet_localhost_id]);
    if (!$user) {
        $new = (object)[
            'username' => $username, 'auth' => 'manual', 'confirmed' => 1, 'mnethostid' => $CFG->mnet_localhost_id,
            'firstname' => 'Plinth', 'lastname' => 'Service', 'email' => 'plinth-service@invalid.example',
            'password' => bin2hex(random_bytes(32)), // never used: the account authenticates by token only
        ];
        $userid = user_create_user($new, true, false);
        $user = $DB->get_record('user', ['id' => $userid], '*', MUST_EXIST);
        $say("created service account $username");
    }

    $roleid = $DB->get_field('role', 'id', ['shortname' => 'plinthservice']);
    if (!$roleid) {
        $roleid = create_role('Plinth service', 'plinthservice', 'Web-service account used by the Plinth learning plugin');
        set_role_contextlevels($roleid, [CONTEXT_SYSTEM]);
        $say('created role plinthservice');
    }
    foreach ($capabilities as $cap) {
        if (!get_capability_info($cap)) {
            $say("capability $cap does not exist in this Moodle; skipped");
            continue;
        }
        assign_capability($cap, CAP_ALLOW, $roleid, $syscontext->id, true);
    }
    role_assign($roleid, $user->id, $syscontext->id);

    $wsm = new webservice();
    $service = $DB->get_record('external_services', ['shortname' => 'plinth_learning']);
    if (!$service) {
        $obj = (object)[
            'name' => 'Plinth learning', 'shortname' => 'plinth_learning', 'enabled' => 1,
            'restrictedusers' => 1, 'downloadfiles' => 0, 'uploadfiles' => 0,
        ];
        $obj->id = $wsm->add_external_service($obj);
        $service = $DB->get_record('external_services', ['id' => $obj->id], '*', MUST_EXIST);
        $say('created external service plinth_learning');
    }
    foreach ($functions as $fn) {
        if (!$wsm->service_function_exists($fn, $service->id)) {
            $wsm->add_external_function_to_service($fn, $service->id);
        }
    }
    if (!$DB->record_exists('external_services_users', ['externalserviceid' => $service->id, 'userid' => $user->id])) {
        $wsm->add_ws_authorised_user((object)['externalserviceid' => $service->id, 'userid' => $user->id]);
    }

    $existing = $DB->get_record('external_tokens', [
        'userid' => $user->id, 'externalserviceid' => $service->id, 'tokentype' => EXTERNAL_TOKEN_PERMANENT,
    ]);
    if ($existing) {
        return $existing->token;
    }
    return \core_external\util::generate_token(EXTERNAL_TOKEN_PERMANENT, $service, $user->id, $syscontext);
};

if ($tokenonly) {
    echo $configure_webservice(), "\n";
    exit(0);
}

// ---- Theme and front page ---------------------------------------------------------------
set_config('theme', 'plinth');
set_config('allowcoursethemes', 0);
$colour = $env('PLINTH_LEARN_BRAND_COLOUR', '#2f5d9e');
if (preg_match('/^#[0-9a-fA-F]{6}$/', $colour)) {
    set_config('brandcolor', $colour, 'theme_plinth');
} else {
    $say("PLINTH_LEARN_BRAND_COLOUR must be #rrggbb; kept the previous value");
}
foreach (['welcometitle' => 'PLINTH_LEARN_WELCOME_TITLE', 'welcomesubtitle' => 'PLINTH_LEARN_WELCOME_SUBTITLE',
          'welcomebody' => 'PLINTH_LEARN_WELCOME_BODY'] as $name => $var) {
    set_config($name, $env($var), 'theme_plinth');
}
set_config('frontpage', '');
set_config('frontpageloggedin', '');
set_config('enablecompletion', 1);
theme_reset_all_caches();
$say('theme_plinth selected');

// ---- Public preview ----------------------------------------------------------------------
set_config('autologinguests', $env('PLINTH_LEARN_PUBLIC_PREVIEW', '0') === '1' ? 1 : 0);
set_config('registerauth', '');
$say('guest auto-login ' . (get_config('core', 'autologinguests') ? 'on' : 'off') . '; self-registration off');

// ---- Identity: LDAP against the directory (lldap) ------------------------------------------
$ldapurl = $env('PLINTH_LDAP_URL');
if ($ldapurl !== '') {
    $ldap = [
        'host_url' => $ldapurl, 'ldap_version' => 3, 'start_tls' => $env('PLINTH_LDAP_START_TLS', '0') === '1' ? 1 : 0,
        'user_type' => 'default', 'contexts' => $env('PLINTH_LDAP_BASE_DN'), 'search_sub' => 1,
        'bind_dn' => $env('PLINTH_LDAP_BIND_DN'), 'bind_pw' => $env('PLINTH_LDAP_BIND_PASSWORD'),
        'user_attribute' => $env('PLINTH_LDAP_USER_ATTRIBUTE', 'uid'),
        'objectclass' => $env('PLINTH_LDAP_USER_FILTER', '(objectClass=person)'),
        'field_map_firstname' => 'givenName', 'field_map_lastname' => 'sn', 'field_map_email' => 'mail',
        'field_updatelocal_firstname' => 'onlogin', 'field_updatelocal_lastname' => 'onlogin',
        'field_updatelocal_email' => 'onlogin',
        'field_lock_firstname' => 'unlocked', 'field_lock_lastname' => 'unlocked', 'field_lock_email' => 'unlocked',
        'changepasswordurl' => $env('PLINTH_PASSWORD_CHANGE_URL'),
    ];
    foreach ($ldap as $name => $value) {
        set_config($name, $value, 'auth_ldap');
    }
    set_config('authpreventaccountcreation', 0);
    set_config('auth', 'manual,ldap');
    $say('LDAP authentication enabled; accounts are created at first sign-in');
} else {
    set_config('auth', 'manual');
    $say('PLINTH_LDAP_URL is empty: Moodle keeps its own accounts (manual authentication only)');
}

// ---- Outbound-call hardening (the rest is in config.php) ---------------------------------
// Scheduled tasks that call out. A class that does not exist in this release is reported, not fatal.
foreach (['\core\task\h5p_get_content_types_task', '\core\task\check_for_updates_task'] as $class) {
    $task = class_exists($class) ? \core\task\manager::get_scheduled_task($class) : null;
    if (!$task) {
        $say("scheduled task $class not found in this release; check 'admin/cli/scheduled_task.php --list' by hand");
        continue;
    }
    if (!$task->get_disabled()) {
        $task->set_disabled(true);
        \core\task\manager::configure_scheduled_task($task);
    }
    $say("scheduled task $class disabled");
}
// The MathJax filter loads its script from a public CDN into members' browsers.
filter_set_global_state('mathjaxloader', TEXTFILTER_DISABLED);
$say('filter mathjaxloader disabled');

// ---- Outbound mail (optional) ----------------------------------------------------------------
set_config('smtphosts', $env('PLINTH_LEARN_SMTP_HOSTS'));
set_config('smtpuser', $env('PLINTH_LEARN_SMTP_USER'));
set_config('smtppass', $env('PLINTH_LEARN_SMTP_PASSWORD'));
if ($env('PLINTH_LEARN_NOREPLY_ADDRESS') !== '') {
    set_config('noreplyaddress', $env('PLINTH_LEARN_NOREPLY_ADDRESS'));
}
$say($env('PLINTH_LEARN_SMTP_HOSTS') === '' ? 'no SMTP host: Moodle sends no email' : 'SMTP host configured');

$configure_webservice();
$say('web service plinth_learning ready (token written by install.sh with --token-only)');
purge_all_caches();
