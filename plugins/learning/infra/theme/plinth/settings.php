<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Plinth theme settings: brand colour and front page text. The logo is Moodle's own
// "compact logo" (Site administration > Appearance > Logos).

defined('MOODLE_INTERNAL') || die();

if ($ADMIN->fulltree) {
    $settings = new theme_boost_admin_settingspage_tabs('themesettingplinth', get_string('configtitle', 'theme_plinth'));
    $page = new admin_settingpage('theme_plinth_brand', get_string('brand', 'theme_plinth'));

    $setting = new admin_setting_configcolourpicker('theme_plinth/brandcolor',
        get_string('brandcolor', 'theme_plinth'), get_string('brandcolor_desc', 'theme_plinth'), '#2f5d9e');
    $setting->set_updatedcallback('theme_reset_all_caches');
    $page->add($setting);

    foreach (['welcometitle', 'welcomesubtitle', 'welcomebody'] as $name) {
        $setting = new admin_setting_configtext('theme_plinth/' . $name,
            get_string($name . '_label', 'theme_plinth'), get_string('welcometext_desc', 'theme_plinth'), '');
        $page->add($setting);
    }

    $settings->add($page);
}
