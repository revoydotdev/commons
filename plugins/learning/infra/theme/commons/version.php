<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Commons theme: a Boost child that owns the site chrome and front page.

defined('MOODLE_INTERNAL') || die();

$plugin->component = 'theme_commons';
$plugin->version = 2026121700;
$plugin->release = '0.1.0';
$plugin->maturity = MATURITY_ALPHA;
$plugin->requires = 2026100200;
$plugin->dependencies = ['theme_boost' => ANY_VERSION];
