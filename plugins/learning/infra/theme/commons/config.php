<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Commons theme configuration.
//
// Inherits Boost's layouts, renderers and SCSS. What differs is done in source, not
// with CSS overrides:
//   layout/drawers.php                         - forked Boost layout: drops the guest Calendar
//                                                link and renders the front page.
//   templates/frontpage.mustache               - welcome page with the course category rail.
//   templates/theme_boost/navbar.mustache      - compact logo beside the site name, dark navbar.
//   templates/theme_boost/footer.mustache      - no "?" footer popover.
// Brand colour and front page text are theme settings (settings.php); the logo is Moodle's
// own compact logo setting.

defined('MOODLE_INTERNAL') || die();

require_once(__DIR__ . '/lib.php');

$THEME->name = 'commons';
$THEME->parents = ['boost'];
$THEME->sheets = [];
$THEME->editor_sheets = [];
$THEME->editor_scss = ['editor'];
$THEME->usefallback = true;
$THEME->scss = function($theme) {
    return theme_commons_get_main_scss_content($theme);
};
$THEME->prescsscallback = 'theme_commons_get_pre_scss';
$THEME->enable_dock = false;
$THEME->yuicssmodules = [];
$THEME->rendererfactory = 'theme_overridden_renderer_factory';
$THEME->requiredblocks = '';
$THEME->addblockposition = BLOCK_ADDBLOCK_POSITION_FLATNAV;
$THEME->iconsystem = \core\output\icon_system::FONTAWESOME;
$THEME->haseditswitch = true;
$THEME->usescourseindex = true;
$THEME->activityheaderconfig = ['notitle' => true];
