<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Commons theme callbacks.

defined('MOODLE_INTERNAL') || die();

/**
 * The brand colour as a #rrggbb string, falling back to a neutral blue when the setting is
 * empty or malformed (it is interpolated into SCSS, so it is validated here).
 */
function theme_commons_brand_colour(): string {
    $colour = trim((string)get_config('theme_commons', 'brandcolor'));
    return preg_match('/^#[0-9a-fA-F]{6}$/', $colour) ? $colour : '#2f5d9e';
}

/**
 * Boost's default preset followed by the Commons brand layer and theme components.
 */
function theme_commons_get_main_scss_content($theme): string {
    global $CFG;
    return file_get_contents($CFG->dirroot . '/theme/boost/scss/preset/default.scss') . "\n" .
        file_get_contents($CFG->dirroot . '/theme/commons/scss/brand.scss') . "\n" .
        file_get_contents($CFG->dirroot . '/theme/commons/scss/commons.scss');
}

/**
 * Bootstrap variables, set before Boost's defaults so its components pick them up.
 */
function theme_commons_get_pre_scss($theme): string {
    global $CFG;
    return '$pl-brand: ' . theme_commons_brand_colour() . ";\n" .
        file_get_contents($CFG->dirroot . '/theme/commons/scss/pre.scss');
}

/**
 * Front page text: the theme settings, or the language strings when a setting is empty.
 *
 * @return array title, subtitle, body
 */
function theme_commons_welcome(): array {
    $out = [];
    foreach (['title' => 'welcometitle', 'subtitle' => 'welcomesubtitle', 'body' => 'welcomebody'] as $key => $name) {
        $value = trim((string)get_config('theme_commons', $name));
        $out[$key] = $value !== "" ? $value : get_string($name, 'theme_commons');
    }
    return $out;
}

/**
 * Course categories for the front page rail: every visible top-level category that holds courses.
 *
 * @return array[] name, url, countlabel
 */
function theme_commons_module_series(): array {
    $series = [];
    foreach (core_course_category::top()->get_children() as $category) {
        $count = $category->get_courses_count();
        if (!$count) {
            continue;
        }
        $series[] = [
            'name' => $category->get_formatted_name(),
            'url' => (new moodle_url('/course/index.php', ['categoryid' => $category->id]))->out(false),
            'countlabel' => get_string('modulecount', 'theme_commons', $count),
        ];
    }
    return $series;
}
