<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import NcButton from '@nextcloud/vue/components/NcButton'
import NcCheckboxRadioSwitch from '@nextcloud/vue/components/NcCheckboxRadioSwitch'
import NcDateTimePickerNative from '@nextcloud/vue/components/NcDateTimePickerNative'
import NcDialog from '@nextcloud/vue/components/NcDialog'
import NcTextArea from '@nextcloud/vue/components/NcTextArea'
import NcTextField from '@nextcloud/vue/components/NcTextField'
import { avatarUrl } from '../lib/avatar.js'
import {
  addDays,
  parseDateInput,
  startOfDay,
  toDateInput,
  toTimeInput,
} from './dates.js'
// The same rules Talk's Set Up a Meeting uses (one shared file, also shipped into the Talk build).
import { rruleFor, CUSTOM_INTERVAL_MIN, CUSTOM_INTERVAL_MAX } from '../utils/calendarLinks.ts'

// Repeat choices, as in Set Up a Meeting.
const RECURRENCE_OPTIONS = [
  { value: '', label: 'Does not repeat' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'custom', label: 'Custom' },
]

const props = defineProps({
  open: { type: Boolean, default: false },
  // Existing event to edit or view; null means create.
  event: { type: Object, default: null },
  // Day to prefill when creating.
  day: { type: Date, default: null },
  readOnly: { type: Boolean, default: false },
  // Where to open a recurring event in the Calendar app (v1: series are not edited here).
  calendarUrl: { type: String, default: '' },
  busy: { type: Boolean, default: false },
  error: { type: String, default: '' },
  // The "Add all active members" set: chairs and active members ({ uid, displayName }), without the viewer.
  recipients: { type: Array, default: () => [] },
  recipientsLoading: { type: Boolean, default: false },
  // Chairs, active members and admins may search every account; observers may not.
  canSearch: { type: Boolean, default: false },
  // async (q) => [{ uid, displayName }]
  searchPeople: { type: Function, default: null },
  // The viewer's own address (compared with the event's ORGANIZER); '' while unknown.
  myEmail: { type: String, default: '' },
})

const emit = defineEmits(['close', 'save', 'remove'])

const formError = ref('')
const confirmingDelete = ref(false)
const form = ref(blankForm(new Date()))

// "Email people", laid out like Talk's Set Up a Meeting attendee list (no chips): one list of rows,
// a selected row is highlighted with a check. It starts with the group's chairs and active members,
// all selected ("Add all active members", on by default). The search box filters the list and, for
// chairs, active members and admins, also finds any account by name or full email address; picking
// one adds them to the list. The server re-checks all of it on send.
const notifyAll = ref(true)
const people = ref([]) // every row in the list: [{ uid, displayName }]
const selectedUids = ref([])
const notifySearch = ref('')
const searchResults = ref([])
const searching = ref(false)
const searchError = ref('')
let searchTimer = null
let searchSeq = 0
const searchLabel = computed(() => {
  if (props.canSearch || (!isCreate.value && canEditInvitees.value)) return 'Search by name or email address'
  return 'Search members'
})
const showNotify = computed(() => isCreate.value && !ro.value
  && (props.recipientsLoading || props.recipients.length > 0 || props.canSearch))

// "Invitees" on an existing, editable, one-off event (1.42.0): its ATTENDEEs, each removable, plus
// the same picker to add people. Saving writes real ATTENDEE lines and Nextcloud sends the calendar
// invitations (accept/decline) and, for anyone removed, a cancellation. Nextcloud only sends them
// for the event's ORGANIZER, so when someone else organizes it the list is read-only here.
const removedEmails = ref([])
const showInvitees = computed(() => !isCreate.value && !ro.value)
const organizer = computed(() => props.event?.organizer || null)
const organizerName = computed(() => organizer.value ? (organizer.value.name || organizer.value.email) : '')
const isOrganizer = computed(() => !organizer.value
  || (props.myEmail !== '' && organizer.value.email === props.myEmail.trim().toLowerCase()))
const canEditInvitees = computed(() => showInvitees.value && isOrganizer.value)
const existingInvitees = computed(() => (props.event?.attendees || [])
  .filter((a) => !organizer.value || a.email !== organizer.value.email))
const showPicker = computed(() => showNotify.value || (canEditInvitees.value
  && (props.recipientsLoading || props.recipients.length > 0 || props.canSearch)))
const PARTSTAT_LABELS = {
  ACCEPTED: 'Accepted',
  DECLINED: 'Declined',
  TENTATIVE: 'Tentative',
  DELEGATED: 'Delegated',
}
function statusLabel(a) {
  if (removedEmails.value.includes(a.email)) return 'Will be removed'
  return PARTSTAT_LABELS[a.partstat] || 'Awaiting reply'
}
function inviteeName(a) {
  return a.name || a.email
}
function toggleRemoved(a) {
  removedEmails.value = removedEmails.value.includes(a.email)
    ? removedEmails.value.filter((e) => e !== a.email)
    : [...removedEmails.value, a.email]
}
function nameList(names) {
  if (names.length <= 2) return names.join(' and ')
  const rest = names.length - 2
  return `${names.slice(0, 2).join(', ')} and ${rest} ${rest === 1 ? 'other' : 'others'}`
}
const inviteHint = computed(() => {
  const added = people.value.filter((p) => selectedUids.value.includes(p.uid)).map((p) => p.displayName)
  const removed = existingInvitees.value.filter((a) => removedEmails.value.includes(a.email)).map(inviteeName)
  const parts = []
  if (added.length) parts.push(`Saving sends a calendar invitation to ${nameList(added)}, who can accept or decline.`)
  if (removed.length) parts.push(`${nameList(removed)} will get a cancellation.`)
  return parts.length ? parts.join(' ') : 'People you pick get a calendar invitation they can accept or decline.'
})
const notifyUids = computed(() => people.value.filter((p) => selectedUids.value.includes(p.uid)).map((p) => p.uid))
const listRows = computed(() => {
  const q = notifySearch.value.trim().toLowerCase()
  const local = q ? people.value.filter((p) => p.displayName.toLowerCase().includes(q) || p.uid.toLowerCase().includes(q)) : people.value
  const known = new Set(people.value.map((p) => p.uid))
  return [...local, ...searchResults.value.filter((r) => !known.has(r.uid))]
})
const notifyHint = computed(() => {
  const chosen = people.value.filter((p) => selectedUids.value.includes(p.uid))
  const n = chosen.length
  if (n === 0) return 'No one will be emailed.'
  const names = chosen.slice(0, 2).map((r) => r.displayName)
  if (n === 1) return `${names[0]} will be emailed.`
  if (n === 2) return `${names[0]} and ${names[1]} will be emailed.`
  return `${names[0]}, ${names[1]} and ${n - 2} ${n - 2 === 1 ? 'other' : 'others'} will be emailed.`
})

function isSelected(uid) {
  return selectedUids.value.includes(uid)
}

function togglePerson(person) {
  if (!people.value.some((p) => p.uid === person.uid)) {
    // A person found by their whole email address keeps it, so they can be invited by address.
    people.value = [...people.value, { uid: person.uid, displayName: person.displayName, ...(person.email ? { email: person.email } : {}) }]
  }
  selectedUids.value = isSelected(person.uid)
    ? selectedUids.value.filter((u) => u !== person.uid)
    : [...selectedUids.value, person.uid]
  syncAll()
}

function toggleAll(on) {
  const defaults = props.recipients.map((r) => r.uid)
  selectedUids.value = on
    ? [...new Set([...selectedUids.value, ...defaults])]
    : selectedUids.value.filter((u) => !defaults.includes(u))
  notifyAll.value = on
}

function syncAll() {
  notifyAll.value = props.recipients.length > 0 && props.recipients.every((r) => isSelected(r.uid))
}

onBeforeUnmount(() => {
  clearTimeout(searchTimer)
  searchSeq++
})

function onSearchInput() {
  clearTimeout(searchTimer)
  searchError.value = ''
  const q = notifySearch.value.trim()
  // Inviting to an existing event, anyone who can edit it may search by any part of a name,
  // user id or email address (1.42.1); on create, searching stays with chairs, active members and admins.
  const allowed = props.canSearch || canEditInvitees.value
  if (q.length < 2 || !allowed || !props.searchPeople) {
    searchResults.value = []
    searching.value = false
    return
  }
  searching.value = true
  const seq = ++searchSeq
  searchTimer = setTimeout(async () => {
    try {
      const found = await props.searchPeople(q)
      if (seq === searchSeq) searchResults.value = found
    } catch {
      if (seq === searchSeq) {
        searchResults.value = []
        searchError.value = 'Search is not available right now.'
      }
    } finally {
      if (seq === searchSeq) searching.value = false
    }
  }, 250)
}

function resetPeople() {
  people.value = props.recipients.map((r) => ({ uid: r.uid, displayName: r.displayName }))
  // A new event emails the active members by default; inviting to an existing one starts empty.
  const preselect = !props.event
  selectedUids.value = preselect ? people.value.map((p) => p.uid) : []
  notifyAll.value = preselect
  removedEmails.value = []
  notifySearch.value = ''
  searchResults.value = []
  searchError.value = ''
}

watch(() => props.recipients, resetPeople)

const isCreate = computed(() => !props.event)
const heading = computed(() => {
  if (isCreate.value) return 'New event'
  return ro.value ? 'Event' : 'Edit event'
})
const seriesNote = computed(() => Boolean(props.event?.recurring))
// Recurring events are read-only in v1.
const ro = computed(() => props.readOnly || seriesNote.value)

function blankForm(day) {
  const base = startOfDay(day)
  return {
    title: '',
    allDay: false,
    multiDay: false,
    startDate: toDateInput(base),
    startTime: '09:00',
    endDate: toDateInput(base),
    endTime: '10:00',
    location: '',
    description: '',
    recurrence: '',
    customInterval: 1,
    customUnit: 'days',
    until: '',
  }
}

const REPEAT_DEFAULTS = { recurrence: '', customInterval: 1, customUnit: 'days', until: '' }

function formFromEvent(ev) {
  const start = ev.start
  let end = ev.end instanceof Date && ev.end > start ? ev.end : start
  if (ev.allDay) {
    // DTEND is exclusive for all-day events; show the last covered day.
    const lastDay = end > start ? addDays(end, -1) : start
    return {
      title: ev.title || '',
      allDay: true,
      multiDay: toDateInput(lastDay) !== toDateInput(start),
      startDate: toDateInput(start),
      startTime: '09:00',
      endDate: toDateInput(lastDay),
      endTime: '10:00',
      location: ev.location || '',
      description: ev.description || '',
      ...REPEAT_DEFAULTS,
    }
  }
  return {
    title: ev.title || '',
    allDay: false,
    multiDay: toDateInput(end) !== toDateInput(start),
    startDate: toDateInput(start),
    startTime: toTimeInput(start),
    endDate: toDateInput(end),
    endTime: toTimeInput(end),
    location: ev.location || '',
    description: ev.description || '',
    ...REPEAT_DEFAULTS,
  }
}

const customUnitOptions = computed(() => {
  const many = Number(form.value.customInterval) !== 1
  return [
    { value: 'days', label: many ? 'days' : 'day' },
    { value: 'weeks', label: many ? 'weeks' : 'week' },
  ]
})

function normalizeCustomInterval() {
  const v = Math.round(Number(form.value.customInterval))
  form.value.customInterval = Number.isFinite(v) ? Math.min(CUSTOM_INTERVAL_MAX, Math.max(CUSTOM_INTERVAL_MIN, v)) : 1
}

// Single-day: the end is on the start's day. Turning Multi-Day on proposes the next day.
watch(() => form.value.multiDay, (on) => {
  if (on && form.value.endDate <= form.value.startDate) {
    const next = parseDateInput(form.value.startDate)
    if (next) form.value.endDate = toDateInput(addDays(next, 1))
  }
})

// Moving the start time keeps the meeting's length, as in Set Up a Meeting.
watch(() => form.value.startTime, (now, before) => {
  if (!now || !before || form.value.allDay) return
  const a = parseDateInput(form.value.startDate, before)
  const b = parseDateInput(form.value.multiDay ? form.value.endDate : form.value.startDate, form.value.endTime)
  const n = parseDateInput(form.value.startDate, now)
  if (!a || !b || !n || b <= a) return
  const end = new Date(n.getTime() + (b.getTime() - a.getTime()))
  if (!form.value.multiDay && toDateInput(end) !== form.value.startDate) return
  form.value.endTime = toTimeInput(end)
  if (form.value.multiDay) form.value.endDate = toDateInput(end)
})

function resetForm() {
  formError.value = ''
  confirmingDelete.value = false
  form.value = props.event ? formFromEvent(props.event) : blankForm(props.day || new Date())
  resetPeople()
}

// Talk's NcDateTimePickerNative works on Dates; the form keeps "YYYY-MM-DD" / "HH:MM" strings.
function dateModel(key) {
  return computed({
    get: () => {
      const [y, m, d] = String(form.value[key] || '').split('-').map(Number)
      return y ? new Date(y, m - 1, d) : new Date()
    },
    set: (v) => {
      if (v instanceof Date && !Number.isNaN(v.getTime())) form.value[key] = toDateInput(v)
    },
  })
}
function timeModel(key) {
  return computed({
    get: () => {
      const [h, min] = String(form.value[key] || '00:00').split(':').map(Number)
      const d = new Date()
      d.setHours(h || 0, min || 0, 0, 0)
      return d
    },
    set: (v) => {
      if (v instanceof Date && !Number.isNaN(v.getTime())) form.value[key] = toTimeInput(v)
    },
  })
}
const startDateModel = dateModel('startDate')
const endDateModel = dateModel('endDate')
const untilModel = computed({
  get: () => {
    const [y, m, d] = String(form.value.until || '').split('-').map(Number)
    return y ? new Date(y, m - 1, d) : null
  },
  set: (v) => { form.value.until = v instanceof Date && !Number.isNaN(v.getTime()) ? toDateInput(v) : '' },
})
const startTimeModel = timeModel('startTime')
const endTimeModel = timeModel('endTime')

watch(
  () => [props.open, props.event, props.day],
  ([open]) => {
    if (open) resetForm()
  },
  { immediate: true },
)

function close() {
  if (!props.busy) emit('close')
}

// NcDialog only closes on Escape when the key reaches it; Nextcloud's text fields keep it, so
// Escape typed in the title (where focus starts) did nothing. Handle it on the form in the
// capture phase, but let an open drop-down or date picker take the first Escape.
function onEscape(event) {
  const target = event.target
  if (target?.getAttribute?.('aria-expanded') === 'true') return
  if (target?.closest?.('.vs--open, .mx-datepicker-popup, [role="listbox"]')) return
  event.preventDefault()
  event.stopPropagation()
  close()
}

function submit() {
  if (ro.value || props.busy) return
  const f = form.value
  const title = f.title.trim()
  if (!title) {
    formError.value = 'Give the event a title.'
    return
  }
  const endDate = f.multiDay ? f.endDate : f.startDate
  let start
  let end
  if (f.allDay) {
    const first = parseDateInput(f.startDate)
    const last = parseDateInput(endDate)
    if (!first || !last) {
      formError.value = 'Enter valid dates.'
      return
    }
    if (last < first) {
      formError.value = 'The end date must be on or after the start date.'
      return
    }
    start = first
    end = addDays(last, 1)
  } else {
    start = parseDateInput(f.startDate, f.startTime)
    end = parseDateInput(endDate, f.endTime)
    if (!start || !end) {
      formError.value = 'Enter valid dates and times.'
      return
    }
    if (end <= start) {
      formError.value = 'The end must be after the start.'
      return
    }
  }
  let rrule = null
  if (isCreate.value && f.recurrence) {
    const untilDay = f.until ? parseDateInput(f.until) : null
    if (f.until && !untilDay) {
      formError.value = 'Enter a valid Repeat until date.'
      return
    }
    if (untilDay && untilDay < startOfDay(start)) {
      formError.value = 'Repeat until must be on or after the start date.'
      return
    }
    // Inclusive: the whole last day counts.
    const until = untilDay ? new Date(untilDay.getFullYear(), untilDay.getMonth(), untilDay.getDate(), 23, 59, 59) : null
    rrule = rruleFor({ recurrence: f.recurrence, interval: Number(f.customInterval), unit: f.customUnit, until })
    if (!rrule) {
      formError.value = 'Choose how often it repeats.'
      return
    }
  }
  formError.value = ''
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  emit('save', {
    title,
    allDay: f.allDay,
    start,
    end,
    location: f.location.trim(),
    description: f.description,
    ...(isCreate.value ? { rrule, timezone } : {}),
    notifyUids: showNotify.value ? [...notifyUids.value] : [],
    ...(canEditInvitees.value
      ? {
          invite: {
            add: people.value.filter((p) => selectedUids.value.includes(p.uid)).map((p) => ({ uid: p.uid, displayName: p.displayName, ...(p.email ? { email: p.email } : {}) })),
            removeEmails: [...removedEmails.value],
          },
        }
      : {}),
  })
}

function confirmRemove() {
  if (ro.value || props.busy) return
  if (!confirmingDelete.value) {
    confirmingDelete.value = true
    return
  }
  emit('remove')
}

function cancelRemove() {
  confirmingDelete.value = false
}

</script>

<template>
  <!-- The same dialog as Talk's Set Up a Meeting: NcDialog, bold labels above Nextcloud's own
       fields, one Date line (a second date for Multi-Day), Start Time / End Time, Repeat, and the
       attendee list (avatar rows, a selected row highlighted with a check). -->
  <NcDialog
    v-if="open"
    :open="open"
    class="calendar-meeting ph-sched-dialog"
    :name="heading"
    size="normal"
    close-on-click-outside
    @update:open="(v) => { if (!v) close() }"
  >
    <form id="ph-sched-event-form" class="calendar-meeting__form" novalidate @submit.prevent="submit" @keydown.esc.capture="onEscape">
      <p v-if="readOnly" class="calendar-meeting__note">This calendar is read-only.</p>
      <p v-else-if="seriesNote" class="calendar-meeting__note">
        This event repeats, so it is read-only here.
        <a v-if="calendarUrl" :href="calendarUrl" class="calendar-meeting__link">Edit in Calendar</a>
      </p>

      <label for="ph-sched-title" class="calendar-meeting__label">Event Title</label>
      <NcTextField
        id="ph-sched-title"
        v-model="form.title"
        label-outside
        :disabled="ro || busy"
        autocomplete="off"
      />
      <label for="ph-sched-description" class="calendar-meeting__label">Description</label>
      <NcTextArea
        id="ph-sched-description"
        v-model="form.description"
        resize="vertical"
        label-outside
        :disabled="ro || busy"
      />

      <span id="ph-sched-date-label" class="calendar-meeting__label">Date</span>
      <div class="calendar-meeting__line" role="group" aria-labelledby="ph-sched-date-label">
        <NcDateTimePickerNative
          id="ph-sched-start-date"
          v-model="startDateModel"
          :label="form.multiDay ? 'Start date' : 'Date'"
          :hide-label="!form.multiDay"
          :disabled="ro || busy"
          type="date"
        />
        <NcDateTimePickerNative
          v-if="form.multiDay"
          id="ph-sched-end-date"
          v-model="endDateModel"
          :label="form.allDay ? 'End date (inclusive)' : 'End date'"
          :disabled="ro || busy"
          type="date"
        />
      </div>
      <div class="calendar-meeting__switches">
        <NcCheckboxRadioSwitch v-model="form.multiDay" :disabled="ro || busy">Multi-Day</NcCheckboxRadioSwitch>
        <NcCheckboxRadioSwitch v-model="form.allDay" :disabled="ro || busy">All day</NcCheckboxRadioSwitch>
      </div>
      <div v-if="!form.allDay" class="calendar-meeting__line calendar-meeting__line--times">
        <div class="calendar-meeting__time-field">
          <span class="calendar-meeting__label" aria-hidden="true">Start Time</span>
          <NcDateTimePickerNative
            id="ph-sched-start-time"
            v-model="startTimeModel"
            :step="300"
            label="Start Time"
            hide-label
            :disabled="ro || busy"
            type="time"
          />
        </div>
        <div class="calendar-meeting__time-field calendar-meeting__time-field--end">
          <span class="calendar-meeting__label" aria-hidden="true">End Time</span>
          <NcDateTimePickerNative
            id="ph-sched-end-time"
            v-model="endTimeModel"
            :step="300"
            label="End Time"
            hide-label
            :disabled="ro || busy"
            type="time"
          />
        </div>
      </div>

      <template v-if="isCreate && !ro">
        <div class="calendar-meeting__flex-wrapper">
          <div class="calendar-meeting__repeat">
            <label for="ph-sched-repeat" class="calendar-meeting__label">Repeat</label>
            <select id="ph-sched-repeat" v-model="form.recurrence" class="calendar-meeting__repeat-select" :disabled="busy">
              <option v-for="o in RECURRENCE_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
            </select>
          </div>
          <NcDateTimePickerNative
            v-if="form.recurrence"
            id="ph-sched-repeat-until"
            v-model="untilModel"
            label="Repeat until (optional)"
            :disabled="busy"
            type="date"
          />
        </div>
        <div v-if="form.recurrence === 'custom'" class="calendar-meeting__flex-wrapper calendar-meeting__custom-repeat">
          <label for="ph-sched-custom-interval" class="calendar-meeting__custom-every">Every</label>
          <input
            id="ph-sched-custom-interval"
            v-model="form.customInterval"
            class="calendar-meeting__custom-number"
            type="number"
            :min="CUSTOM_INTERVAL_MIN"
            :max="CUSTOM_INTERVAL_MAX"
            step="1"
            inputmode="numeric"
            :disabled="busy"
            @change="normalizeCustomInterval"
          >
          <select
            v-model="form.customUnit"
            class="calendar-meeting__repeat-select calendar-meeting__custom-unit"
            aria-label="Repeat unit"
            :disabled="busy"
          >
            <option v-for="o in customUnitOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </div>
      </template>

      <label for="ph-sched-location" class="calendar-meeting__label">Location</label>
      <NcTextField
        id="ph-sched-location"
        v-model="form.location"
        label-outside
        :disabled="ro || busy"
      />

      <template v-if="showInvitees">
        <h5 class="calendar-meeting__header calendar-meeting__label">Invitees</h5>
        <p v-if="organizer" class="calendar-meeting__hint">Organizer: {{ organizerName }}</p>
        <ul v-if="existingInvitees.length" class="calendar-meeting__attendees" aria-label="Invitees">
          <li v-for="a in existingInvitees" :key="a.email">
            <div class="selectable-participant invitee" :class="{ 'invitee--removed': removedEmails.includes(a.email) }">
              <span class="invitee__initial" aria-hidden="true">{{ inviteeName(a).trim().charAt(0).toUpperCase() }}</span>
              <span class="selectable-participant__content">
                <span class="selectable-participant__content-name">{{ inviteeName(a) }}</span>
                <span class="invitee__status">{{ statusLabel(a) }}</span>
              </span>
              <NcButton
                v-if="canEditInvitees"
                class="invitee__action"
                variant="tertiary"
                :aria-label="`${removedEmails.includes(a.email) ? 'Keep' : 'Remove'} ${inviteeName(a)}`"
                :disabled="busy"
                @click="toggleRemoved(a)"
              >
                {{ removedEmails.includes(a.email) ? 'Keep' : 'Remove' }}
              </NcButton>
            </div>
          </li>
        </ul>
        <p v-else class="calendar-meeting__hint">No one is invited yet.</p>
        <p v-if="!canEditInvitees" class="calendar-meeting__hint">
          Only the organizer, {{ organizerName }}, can change who is invited.
        </p>
      </template>

      <template v-if="showPicker">
        <h5 class="calendar-meeting__header calendar-meeting__label">{{ isCreate ? 'Email people' : 'Invite people' }}</h5>
        <p v-if="recipientsLoading" class="calendar-meeting__hint" role="status">Loading members...</p>
        <template v-else>
          <NcCheckboxRadioSwitch
            v-if="recipients.length"
            :model-value="notifyAll"
            :disabled="busy"
            @update:model-value="toggleAll"
          >
            Add all active members
          </NcCheckboxRadioSwitch>
          <NcTextField
            v-model="notifySearch"
            class="calendar-meeting__searchbox"
            type="search"
            :label="searchLabel"
            :placeholder="searchLabel"
            autocomplete="off"
            :disabled="busy"
            @update:model-value="onSearchInput"
          />
          <ul v-if="listRows.length" class="calendar-meeting__attendees" :aria-label="isCreate ? 'People to email' : 'People to invite'">
            <li v-for="r in listRows" :key="r.uid">
              <label class="selectable-participant">
                <input
                  :checked="isSelected(r.uid)"
                  type="checkbox"
                  class="selectable-participant__checkbox"
                  :aria-label="r.displayName"
                  :disabled="busy"
                  @change="togglePerson(r)"
                >
                <img class="selectable-participant__avatar" :src="avatarUrl(r.uid, 64)" alt="" width="32" height="32" loading="lazy">
                <span class="selectable-participant__content">
                  <span class="selectable-participant__content-name">{{ r.displayName }}</span>
                </span>
                <svg class="selectable-participant__check-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                  <path fill="currentColor" d="M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z" />
                </svg>
              </label>
            </li>
          </ul>
          <p v-else-if="searching" class="calendar-meeting__hint" role="status">Searching...</p>
          <p v-else-if="searchError" class="calendar-meeting__hint" role="status">{{ searchError }}</p>
          <p v-else class="calendar-meeting__hint">No results</p>
          <p v-if="isCreate">{{ notifyHint }} Each email has an Add to My Calendar file.</p>
          <p v-else>{{ inviteHint }}</p>
        </template>
      </template>

      <!-- Lets Enter in a field submit the form; the visible Save button is in the actions row. -->
      <button v-if="!ro" type="submit" hidden />
    </form>

    <template #actions>
      <p v-if="formError || error" class="calendar-meeting__invalid-hint" role="alert">{{ formError || error }}</p>
      <template v-if="!isCreate && !ro">
        <template v-if="!confirmingDelete">
          <NcButton variant="error" :disabled="busy" @click="confirmRemove">Delete</NcButton>
        </template>
        <template v-else>
          <span class="calendar-meeting__confirm">{{ seriesNote ? 'Delete the whole series?' : 'Delete this event?' }}</span>
          <NcButton variant="error" :disabled="busy" @click="confirmRemove">Confirm delete</NcButton>
          <NcButton :disabled="busy" @click="cancelRemove">Keep</NcButton>
        </template>
      </template>
      <NcButton v-if="!ro" variant="primary" :disabled="busy" @click="submit">
        <template #icon>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <path fill="currentColor" d="M21,7L9,19L3.5,13.5L4.91,12.09L9,16.17L19.59,5.59L21,7Z" />
          </svg>
        </template>
        {{ busy ? 'Saving...' : 'Save' }}
      </NcButton>
    </template>
  </NcDialog>
</template>

<style scoped>
/* Copied from Talk's Set Up a Meeting (CalendarEventsDialog.vue with Commons patches 0051/0052) and
   its SelectableParticipant row, so the two dialogs look the same. Keep them in step. */
.calendar-meeting__label {
  display: block;
  margin-block: calc(var(--default-grid-baseline) * 2) var(--default-grid-baseline);
  font-size: var(--default-font-size);
  font-weight: bold;
}

h5.calendar-meeting__label {
  margin-block: calc(var(--default-grid-baseline) * 2) var(--default-grid-baseline);
  line-height: inherit;
}

.calendar-meeting__repeat {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
}

.calendar-meeting__repeat .calendar-meeting__label {
  margin-block: 0 2px;
}

.calendar-meeting__flex-wrapper:not(.calendar-meeting__custom-repeat) {
  align-items: flex-start;
}

.calendar-meeting__repeat-select {
  box-sizing: border-box;
  width: 100%;
  height: var(--default-clickable-area);
  min-height: var(--default-clickable-area);
  margin: 0;
}

.calendar-meeting {
  --item-height: calc(2lh + var(--default-grid-baseline) * 2);
}

.calendar-meeting :deep(.dialog__actions) {
  align-items: center;
  flex-wrap: wrap;
}

.calendar-meeting__form {
  display: flex;
  flex-direction: column;
  margin: calc(var(--default-grid-baseline) / 2);
  gap: var(--default-grid-baseline);
}

.calendar-meeting__note {
  margin: 0;
  color: var(--color-text-maxcontrast);
}

.calendar-meeting__link {
  color: var(--color-primary-element);
  text-decoration: underline;
}

.calendar-meeting__header {
  margin-block: calc(var(--default-grid-baseline) * 2);
}

.calendar-meeting__invalid-hint {
  margin: 0;
  color: var(--color-text-error);
}

.calendar-meeting__confirm {
  font-weight: 600;
}

.calendar-meeting__hint {
  margin: 0;
  color: var(--color-text-maxcontrast);
}

.calendar-meeting__flex-wrapper {
  display: flex;
  align-items: center;
  gap: calc(var(--default-grid-baseline) * 2);
}

.calendar-meeting__switches {
  display: flex;
  flex-wrap: wrap;
  gap: calc(var(--default-grid-baseline) * 4);
}

.calendar-meeting__line {
  display: flex;
  align-items: center;
  gap: calc(var(--default-grid-baseline) * 2);
}

.calendar-meeting__line :deep(.native-datetime-picker) {
  flex: 1 1 0;
  min-width: 0;
  width: auto;
  margin-bottom: 0;
}

/* Start Time at the leading edge, End Time at the trailing edge (label right-aligned), as Talk 0056. */
.calendar-meeting__line--times {
  align-items: flex-start;
  justify-content: space-between;
}

.calendar-meeting__time-field {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  min-width: 0;
}

.calendar-meeting__time-field--end {
  align-items: flex-end;
  text-align: end;
}

/* A fixed width (Talk 0057/0058). Doubled class: the generic `.calendar-meeting .native-datetime-picker`
   50% rule below is equally specific and later, and 50% of a shrink-to-fit box collapses to "0". */
.calendar-meeting__time-field.calendar-meeting__time-field :deep(.native-datetime-picker) {
  width: 9.5em;
  max-width: 100%;
}

.calendar-meeting__custom-repeat {
  gap: calc(var(--default-grid-baseline) * 2);
}

.calendar-meeting__custom-every {
  font-weight: 700;
}

.calendar-meeting__custom-number {
  width: 5em;
  min-height: var(--default-clickable-area);
  margin: 0;
}

.calendar-meeting__custom-unit {
  flex: 1 1 0;
  width: auto;
}

.calendar-meeting__searchbox {
  margin-inline: var(--default-grid-baseline);
  margin-block-end: var(--default-grid-baseline);
  width: calc(100% - var(--default-grid-baseline) * 2) !important;
}

.calendar-meeting__attendees {
  max-height: calc(5.5 * var(--item-height));
  margin: 0;
  padding: var(--default-grid-baseline) 0;
  overflow-y: auto;
  list-style: none;
}

.calendar-meeting :deep(.native-datetime-picker) {
  width: calc(50% - var(--default-grid-baseline));
  margin-bottom: var(--default-grid-baseline);
}

/* Talk's SelectableParticipant row. */
.selectable-participant {
  position: relative;
  display: flex;
  align-items: center;
  gap: calc(2 * var(--default-grid-baseline));
  padding: var(--default-grid-baseline);
  margin: var(--default-grid-baseline);
  border-radius: var(--border-radius-element, 32px);
  line-height: 20px;
  cursor: pointer;
}

.selectable-participant * {
  cursor: pointer;
}

.selectable-participant:hover,
.selectable-participant:focus-within,
.selectable-participant:has(:active),
.selectable-participant:has(:focus-visible) {
  background-color: var(--color-background-hover);
}

.selectable-participant:has(input:focus-visible) {
  outline: 2px solid var(--color-main-text);
  box-shadow: 0 0 0 4px var(--color-main-background);
}

.selectable-participant:has(input:checked) {
  background-color: var(--color-primary-light);
}

.selectable-participant:has(input:checked):hover,
.selectable-participant:has(input:checked):focus-within,
.selectable-participant:has(input:checked):has(:active) {
  background-color: var(--color-primary-light-hover);
}

.selectable-participant__checkbox {
  position: absolute;
  top: 0;
  inset-inline-start: 0;
  z-index: -1;
  opacity: 0;
}

.selectable-participant__avatar {
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  border-radius: 50%;
}

.selectable-participant__content {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

.selectable-participant__content-name {
  font-weight: 500;
}

/* Invitee rows: the participant row look, without the pick-me affordances. */
.selectable-participant.invitee,
.selectable-participant.invitee * {
  cursor: default;
}

.selectable-participant.invitee :deep(button),
.selectable-participant.invitee :deep(button *) {
  cursor: pointer;
}

.invitee__initial {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background-color: var(--color-primary-element-light);
  color: var(--color-primary-element-light-text);
  font-weight: bold;
}

.invitee__status {
  color: var(--color-text-maxcontrast);
}

.invitee--removed .selectable-participant__content-name {
  text-decoration: line-through;
}

.invitee__action {
  margin-inline-start: auto;
}

.selectable-participant__check-icon {
  display: none;
  margin-inline-start: auto;
  flex-shrink: 0;
  width: var(--default-clickable-area);
}

.selectable-participant:has(input:checked) .selectable-participant__check-icon {
  display: block;
}
</style>
