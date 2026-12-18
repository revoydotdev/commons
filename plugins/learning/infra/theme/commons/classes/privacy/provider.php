<?php
// SPDX-License-Identifier: GPL-3.0-or-later
// Privacy provider for theme_commons.

namespace theme_commons\privacy;

/**
 * The theme stores no personal data.
 */
class provider implements \core_privacy\local\metadata\null_provider {
    public static function get_reason(): string {
        return 'privacy:metadata';
    }
}
