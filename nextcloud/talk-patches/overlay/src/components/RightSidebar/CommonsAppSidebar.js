/**
 * SPDX-FileCopyrightText: 2026 Commons
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Commons 0075: the sidebar's close button collapses the panel to the right, so it shows a right-facing arrow
// and says "Collapse sidebar" instead of an X and "Close sidebar". NcAppSidebar has no slot or prop for that
// button, and it resolves its icon by the local component name `IconClose`, so this subclass registers a
// different component under that name. Everything else (render, props, events) is NcAppSidebar's own.

import { t } from '@nextcloud/l10n'
import NcAppSidebar from '@nextcloud/vue/components/NcAppSidebar'
import IconArrowCollapseRight from 'vue-material-design-icons/ArrowCollapseRight.vue'

export default {
	name: 'CommonsAppSidebar',
	extends: NcAppSidebar,
	// Scoped styles are matched by the component type's scope id; an extending object has none of its own.
	__scopeId: NcAppSidebar.__scopeId,

	components: {
		IconClose: IconArrowCollapseRight,
	},

	data() {
		return {
			closeTranslated: t('spreed', 'Collapse sidebar'),
		}
	},
}
