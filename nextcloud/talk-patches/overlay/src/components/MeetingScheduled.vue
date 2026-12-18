<!--
  - Commons: the confirmation shown after Set Up a Meeting succeeds, modelled on Zoom's
  - post-schedule screen: what was scheduled, one-click "add to my calendar" for Google, Outlook and
  - Apple (.ics), and Copy invitation / Copy link. Link building is src/utils/calendarLinks.ts.
-->

<script setup lang="ts">
import type { CalendarEvent } from '../utils/calendarLinks.ts'

import { getCurrentUser } from '@nextcloud/auth'
import { showError, showSuccess } from '@nextcloud/dialogs'
import { getLocale, t } from '@nextcloud/l10n'
import { computed } from 'vue'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcDialog from '@nextcloud/vue/components/NcDialog'
import IconCalendarPlus from 'vue-material-design-icons/CalendarPlus.vue'
import IconCheckCircleOutline from 'vue-material-design-icons/CheckCircleOutline.vue'
import IconContentCopy from 'vue-material-design-icons/ContentCopy.vue'
import IconDownload from 'vue-material-design-icons/Download.vue'
import IconLinkVariant from 'vue-material-design-icons/LinkVariant.vue'
import {
	buildIcs,
	describeRrule,
	googleCalendarUrl,
	icsFilename,
	outlookCalendarUrl,
	plainTextInvite,
} from '../utils/calendarLinks.ts'
import { formatInviteTime, timezoneHint } from '../utils/inviteTimezone.ts'
import { generateUrl } from '@nextcloud/router'

const props = defineProps<{
	event: CalendarEvent
	container?: string
}>()

const open = defineModel<boolean>('open', { required: true })

const end = computed(() => props.event.end ?? new Date(props.event.start.getTime() + 60 * 60 * 1000))
const locale = getLocale().replace('_', '-')
/** Show UTC and the organiser's browser zone captured when scheduling. */
const inviteTime = computed(() => formatInviteTime({
	start: props.event.start,
	end: end.value,
	allDay: props.event.allDay,
	organiserZone: props.event.timezone,
	locale,
}))
const tzHint = timezoneHint()
const tzSettingsUrl = generateUrl(tzHint.href)
const repeats = computed(() => describeRrule(props.event.rrule, locale, props.event.timezone))
const isRecurring = computed(() => !!props.event.rrule)

const invitation = computed(() => plainTextInvite(props.event, {
	when: `${inviteTime.value}\n${t('spreed', tzHint.text)}: ${new URL(tzSettingsUrl, window.location.origin).href}`,
	organizer: getCurrentUser()?.displayName,
	repeats: repeats.value,
}))

const links = computed(() => [
	{ id: 'google', label: t('spreed', 'Google Calendar'), href: googleCalendarUrl(props.event) },
	{ id: 'outlook', label: t('spreed', 'Outlook.com'), href: outlookCalendarUrl(props.event, 'live') },
	{ id: 'office365', label: t('spreed', 'Outlook (Microsoft 365)'), href: outlookCalendarUrl(props.event, 'office365') },
])

/**
 * Hand the browser an .ics file: Apple Calendar, Outlook desktop and most others open it directly.
 */
function downloadIcs() {
	const href = URL.createObjectURL(new Blob([buildIcs(props.event)], { type: 'text/calendar;charset=utf-8' }))
	const link = document.createElement('a')
	link.href = href
	link.download = icsFilename(props.event)
	document.body.appendChild(link)
	link.click()
	link.remove()
	setTimeout(() => URL.revokeObjectURL(href), 1000)
}

/**
 * @param text what to put on the clipboard
 * @param done the success message
 */
async function copy(text: string, done: string) {
	try {
		await navigator.clipboard.writeText(text)
		showSuccess(done)
	} catch {
		showError(t('spreed', 'Could not copy to the clipboard'))
	}
}
</script>

<template>
	<NcDialog
		v-model:open="open"
		class="meeting-scheduled"
		:name="t('spreed', 'Meeting scheduled')"
		size="normal"
		closeOnClickOutside
		:container="container">
		<div class="meeting-scheduled__summary">
			<IconCheckCircleOutline class="meeting-scheduled__check" :size="32" />
			<div>
				<h3 class="meeting-scheduled__title">
					{{ event.title }}
				</h3>
				<p class="meeting-scheduled__when">
					{{ inviteTime }}
				</p>
				<p class="meeting-scheduled__tz">
					<a :href="tzSettingsUrl">{{ t('spreed', tzHint.text) }}</a>
				</p>
				<p v-if="repeats" class="meeting-scheduled__repeats">
					{{ t('spreed', 'Repeats: {repeats}', { repeats }) }}
				</p>
				<p v-if="event.url" class="meeting-scheduled__link">
					<a :href="event.url" target="_blank" rel="noopener noreferrer">{{ event.url }}</a>
				</p>
			</div>
		</div>

		<h5 class="meeting-scheduled__label">
			{{ t('spreed', 'Add to My Calendar') }}
		</h5>
		<div class="meeting-scheduled__buttons">
			<NcButton
				v-for="link in links"
				:key="link.id"
				:href="link.href"
				target="_blank"
				rel="noopener noreferrer">
				<template #icon>
					<IconCalendarPlus :size="20" />
				</template>
				{{ link.label }}
			</NcButton>
			<NcButton @click="downloadIcs">
				<template #icon>
					<IconDownload :size="20" />
				</template>
				{{ t('spreed', 'Apple Calendar (.ics)') }}
			</NcButton>
		</div>
		<p v-if="isRecurring" class="meeting-scheduled__note">
			{{ t('spreed', 'Outlook links add the first meeting only. For the whole series, use the .ics file.') }}
		</p>

		<template #actions>
			<NcButton @click="copy(event.url ?? '', t('spreed', 'Link copied'))">
				<template #icon>
					<IconLinkVariant :size="20" />
				</template>
				{{ t('spreed', 'Copy link') }}
			</NcButton>
			<NcButton variant="primary" @click="copy(invitation, t('spreed', 'Invitation copied'))">
				<template #icon>
					<IconContentCopy :size="20" />
				</template>
				{{ t('spreed', 'Copy invitation') }}
			</NcButton>
		</template>
	</NcDialog>
</template>

<style lang="scss" scoped>
.meeting-scheduled {
	&__summary {
		display: flex;
		gap: calc(var(--default-grid-baseline) * 3);
		align-items: flex-start;
		margin-block-end: calc(var(--default-grid-baseline) * 2);
	}

	&__check {
		flex: 0 0 auto;
		color: var(--color-success-text, var(--color-success));
	}

	&__title {
		margin: 0 0 var(--default-grid-baseline);
		font-size: 1.25em;
		font-weight: 700;
		overflow-wrap: anywhere;
	}

	&__when,
	&__tz,
	&__repeats,
	&__link {
		margin: 0 0 var(--default-grid-baseline);
	}

	&__tz {
		color: var(--color-text-maxcontrast);
	}

	&__when {
		font-weight: 600;
	}

	&__link a {
		// Link text, not a fill: the light-text variant is the one that stays >= 4.5:1 on the dialog surface in both themes.
		color: var(--color-primary-element-light-text, var(--color-primary-element));
		overflow-wrap: anywhere;
	}

	&__label {
		margin-block: calc(var(--default-grid-baseline) * 2) var(--default-grid-baseline);
		font-weight: 700;
	}

	&__buttons {
		display: flex;
		flex-wrap: wrap;
		gap: var(--default-grid-baseline);
	}

	&__note {
		margin-block-start: var(--default-grid-baseline);
		color: var(--color-text-maxcontrast);
	}
}
</style>
