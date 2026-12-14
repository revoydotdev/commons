<script setup>
// After adding an event on the Calendar tab: the same confirmation (and look) as Talk's Meeting scheduled,
// with Add to My Calendar (Google, Outlook.com, Microsoft 365, Apple .ics) for the person who added it.
import { computed } from 'vue'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcDialog from '@nextcloud/vue/components/NcDialog'
import {
  buildIcs,
  describeRrule,
  googleCalendarUrl,
  icsFilename,
  outlookCalendarUrl,
} from '../utils/calendarLinks.ts'

const props = defineProps({
  open: { type: Boolean, default: false },
  // { title, start, end, allDay, description, location, rrule, timezone, uid }
  event: { type: Object, default: null },
  // "Event saved. 3 members were emailed." or empty.
  status: { type: String, default: '' },
})
const emit = defineEmits(['close'])


// calendarLinks.ts reads all-day dates from the UTC fields; the dialog gives local midnights.
const asUtcDay = (d) => new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
const linkEvent = computed(() => {
  const ev = props.event
  if (!ev) return null
  return {
    title: ev.title,
    start: ev.allDay ? asUtcDay(ev.start) : ev.start,
    end: ev.allDay ? asUtcDay(ev.end) : ev.end,
    allDay: !!ev.allDay,
    description: ev.description || '',
    location: ev.location || '',
    rrule: ev.rrule || null,
    timezone: ev.timezone || undefined,
    uid: ev.uid,
  }
})

const when = computed(() => {
  const ev = props.event
  if (!ev) return ''
  const day = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }
  if (ev.allDay) {
    const last = new Date(ev.end.getTime() - 86400000)
    const a = ev.start.toLocaleDateString(undefined, day)
    const b = last.toLocaleDateString(undefined, day)
    return a === b || last < ev.start ? a : `${a} - ${b}`
  }
  const time = { hour: 'numeric', minute: '2-digit' }
  const sameDay = ev.start.toDateString() === ev.end.toDateString()
  const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
    .formatToParts(ev.start).find((p) => p.type === 'timeZoneName')?.value || ''
  const end = sameDay ? ev.end.toLocaleTimeString(undefined, time) : ev.end.toLocaleString(undefined, { ...day, ...time })
  return `${ev.start.toLocaleDateString(undefined, day)}, ${ev.start.toLocaleTimeString(undefined, time)} - ${end} ${zone}`.trim()
})
const repeats = computed(() => describeRrule(props.event?.rrule, undefined, props.event?.timezone))

const links = computed(() => linkEvent.value
  ? [
      { id: 'google', label: 'Google Calendar', href: googleCalendarUrl(linkEvent.value) },
      { id: 'outlook', label: 'Outlook.com', href: outlookCalendarUrl(linkEvent.value, 'live') },
      { id: 'office365', label: 'Outlook (Microsoft 365)', href: outlookCalendarUrl(linkEvent.value, 'office365') },
    ]
  : [])

function downloadIcs() {
  if (!linkEvent.value) return
  const href = URL.createObjectURL(new Blob([buildIcs(linkEvent.value)], { type: 'text/calendar;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = href
  a.download = icsFilename(linkEvent.value)
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}

</script>

<template>
  <NcDialog
    v-if="open && event"
    :open="open"
    class="meeting-scheduled"
    name="Event added"
    size="normal"
    close-on-click-outside
    @update:open="(v) => { if (!v) emit('close') }"
  >
    <div class="meeting-scheduled__summary">
      <svg class="meeting-scheduled__check" viewBox="0 0 24 24" width="32" height="32" aria-hidden="true"><path fill="currentColor" d="M12 2C6.5 2 2 6.5 2 12S6.5 22 12 22 22 17.5 22 12 17.5 2 12 2M12 20C7.59 20 4 16.41 4 12S7.59 4 12 4 20 7.59 20 12 16.41 20 12 20M16.59 7.58L10 14.17L7.41 11.59L6 13L10 17L18 9L16.59 7.58Z" /></svg>
      <div>
        <h3 class="meeting-scheduled__title">{{ event.title }}</h3>
        <p class="meeting-scheduled__when">{{ when }}</p>
        <p v-if="repeats" class="meeting-scheduled__repeats">Repeats: {{ repeats }}</p>
        <p v-if="event.location" class="meeting-scheduled__repeats">{{ event.location }}</p>
        <p v-if="status" class="meeting-scheduled__tz" role="status">{{ status }}</p>
      </div>
    </div>

    <h5 class="meeting-scheduled__label">Add to My Calendar</h5>
    <div class="meeting-scheduled__buttons">
      <NcButton
        v-for="link in links"
        :key="link.id"
        :href="link.href"
        target="_blank"
        rel="noopener noreferrer"
      >
        <template #icon>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M19,19V8H5V19H19M16,1H18V3H19A2,2 0 0,1 21,5V19A2,2 0 0,1 19,21H5C3.89,21 3,20.1 3,19V5C3,3.89 3.89,3 5,3H6V1H8V3H16V1M11,9.5H13V12.5H16V14.5H13V17.5H11V14.5H8V12.5H11V9.5Z" /></svg>
        </template>
        {{ link.label }}
      </NcButton>
      <NcButton @click="downloadIcs">
        <template #icon>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M5,20H19V18H5M19,9H15V3H9V9H5L12,16L19,9Z" /></svg>
        </template>
        Apple Calendar (.ics)
      </NcButton>
    </div>
    <p v-if="event.rrule" class="meeting-scheduled__note">
      Outlook links add the first event only. For the whole series, use the .ics file.
    </p>

    <template #actions>
      <NcButton variant="primary" @click="emit('close')">Done</NcButton>
    </template>
  </NcDialog>
</template>

<style scoped>
/* Copied from Talk's MeetingScheduled.vue (spreed-project-chat overlay); keep them in step. */
.meeting-scheduled__summary {
  display: flex;
  gap: calc(var(--default-grid-baseline) * 3);
  align-items: flex-start;
  margin-block-end: calc(var(--default-grid-baseline) * 2);
}

.meeting-scheduled__check {
  flex: 0 0 auto;
  color: var(--color-success-text, var(--color-success));
}

.meeting-scheduled__title {
  margin: 0 0 var(--default-grid-baseline);
  font-size: 1.25em;
  font-weight: 700;
  overflow-wrap: anywhere;
}

.meeting-scheduled__when,
.meeting-scheduled__tz,
.meeting-scheduled__repeats {
  margin: 0 0 var(--default-grid-baseline);
}

.meeting-scheduled__tz {
  color: var(--color-text-maxcontrast);
}

.meeting-scheduled__when {
  font-weight: 600;
}

.meeting-scheduled__label {
  margin-block: calc(var(--default-grid-baseline) * 2) var(--default-grid-baseline);
  font-weight: 700;
}

.meeting-scheduled__buttons {
  display: flex;
  flex-wrap: wrap;
  gap: var(--default-grid-baseline);
}

.meeting-scheduled__note {
  margin-block-start: var(--default-grid-baseline);
  color: var(--color-text-maxcontrast);
}
</style>
