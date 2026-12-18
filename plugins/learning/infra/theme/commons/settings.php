<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Commons theme settings: brand colour and front page text. The logo is Moodle's own
// "compact logo" (Site administration > Appearance > Logos).

defined('MOODLE_INTERNAL') || die();

if ($ADMIN->fulltree) {
    $settings = new theme_boost_admin_settingspage_tabs('themesettingcommons', get_string('configtitle', 'theme_commons'));
    $page = new admin_settingpage('theme_commons_brand', get_string('brand', 'theme_commons'));

    $setting = new admin_setting_configcolourpicker('theme_commons/brandcolor',
        get_string('brandcolor', 'theme_commons'), get_string('brandcolor_desc', 'theme_commons'), '#2f5d9e');
    $setting->set_updatedcallback('theme_reset_all_caches');
    $page->add($setting);

    foreach (['welcometitle', 'welcomesubtitle', 'welcomebody'] as $name) {
        $setting = new admin_setting_configtext('theme_commons/' . $name,
            get_string($name . '_label', 'theme_commons'), get_string('welcometext_desc', 'theme_commons'), '');
        $page->add($setting);
    }

    $settings->add($page);
}
