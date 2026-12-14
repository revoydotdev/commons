<script setup>
import { computed, defineAsyncComponent, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import axios from '@nextcloud/axios'
import { generateUrl } from '@nextcloud/router'
import { listEvents, saveEvent, deleteEvent, calendarEditUrl } from './caldav.js'
import { createRangeCache, isAbortError, MONTH_DEBOUNCE_MS } from './rangeCache.js'
import MonthGrid from './MonthGrid.vue'
import AgendaList from './AgendaList.vue'
import {
  addMonths,
  firstOfMonth,
  gridRange,
  monthLabel,
  startOfDay,
} from './dates.js'

const props = defineProps({
  projectId: { type: Number, required: true },
})

const calendar = ref(null) // { href, writable, name } once loaded
const calendarLoading = ref(true)
const calendarError = ref('')

const view = ref('month') // 'month' | 'agenda'
const cursor = ref(firstOfMonth(new Date()))
const events = ref([])
const eventsLoading = ref(false)
const eventsError = ref('')
let requestSeq = 0

const dialog = ref({ open: false, event: null, day: null })
const dialogBusy = ref(false)
const dialogError = ref('')
// "Email members" picker on a new event: loaded once, the first time the dialog opens to create.
// The picker's "Add all active members" set (chairs and active members) and whether the viewer
// may search beyond the group (chairs, active members and admins).
const recipients = ref([])
const canSearchPeople = ref(false)
const recipientsLoading = ref(false)
let recipientsLoaded = false
const noticeStatus = ref('')
// Invitees on an existing event: the viewer's own address (to tell whether they are its ORGANIZER,
// and to write ORGANIZER when the event has none), loaded once from the addresses endpoint.
const myEmail = ref('')
let meLoaded = false
const inviteStatus = ref('')
// The confirmation after adding an event (Add to My Calendar), like Talk's Meeting scheduled.
const added = ref({ open: false, event: null })

// The dialogs (NcDialog, the date and time pickers) are their own chunk, fetched the first
// time one opens. After that they stay mounted, as before. Once the tab is idle the chunk is
// fetched ahead, so the first "Add event" does not wait for the network.
const loadEventDialog = () => import('./EventDialog.vue')
const loadEventAdded = () => import('./EventAdded.vue')
const EventDialog = defineAsyncComponent(loadEventDialog)
const EventAdded = defineAsyncComponent(loadEventAdded)
onMounted(() => {
  if (typeof window.requestIdleCallback !== 'function') return
  window.requestIdleCallback(() => {
    loadEventDialog().catch(() => {})
    loadEventAdded().catch(() => {})
  })
})
const dialogUsed = ref(false)
const addedUsed = ref(false)
watch(() => dialog.value.open, (open) => { if (open) dialogUsed.value = true })
watch(() => added.value.open, (open) => { if (open) addedUsed.value = true })

const hasCalendar = computed(() => Boolean(calendar.value?.href))
const writable = computed(() => Boolean(calendar.value?.writable))
const calendarUrl = computed(() => {
  const ev = dialog.value.event
  return ev?.recurring && ev.href ? calendarEditUrl(ev, generateUrl('/apps/calendar')) : ''
})
const title = computed(() => monthLabel(cursor.value))

async function loadCalendar() {
  calendarLoading.value = true
  calendarError.value = ''
  try {
    const { data } = await axios.get(generateUrl(`/apps/projecthub/p/${props.projectId}/data/calendar`))
    calendar.value = {
      href: data?.href || null,
      writable: Boolean(data?.writable),
      name: data?.name || '',
    }
  } catch {
    calendarError.value = 'Could not load the project calendar.'
  } finally {
    calendarLoading.value = false
  }
  if (hasCalendar.value) await loadEvents()
}

const cache = createRangeCache()
let abortCtl = null
let monthTimer = null
let activatedOnce = false
let eventsLoadedOnce = false

function abortInFlight() {
  requestSeq++
  if (abortCtl) {
    abortCtl.abort()
    abortCtl = null
  }
}

/**
 * Load the events of the current grid range. A fresh cached range renders without fetching; a
 * stale one renders at once and is refetched in the background. `force` skips the cache check,
 * `background` keeps the current events on screen with no loading or error state (a failure
 * keeps what is shown).
 */
async function loadEvents({ force = false, background = false } = {}) {
  const href = calendar.value?.href
  if (!href) return
  const { start, end } = gridRange(cursor.value)
  const hit = cache.get(href, start, end)
  if (hit && !force) {
    events.value = hit.events
    eventsError.value = ''
    eventsLoading.value = false
    if (hit.fresh) {
      abortInFlight()
      return
    }
  }
  const quiet = background || Boolean(hit)
  abortInFlight()
  const seq = requestSeq
  const ctl = typeof AbortController === 'function' ? new AbortController() : null
  abortCtl = ctl
  if (!quiet) {
    eventsLoading.value = true
    eventsError.value = ''
  }
  try {
    const result = await listEvents(href, start, end, ctl ? { signal: ctl.signal } : {})
    const list = Array.isArray(result) ? result : []
    cache.set(href, start, end, list)
    eventsLoadedOnce = true
    if (seq === requestSeq) events.value = list
  } catch (e) {
    if (seq === requestSeq && !isAbortError(e) && !quiet) eventsError.value = 'Could not load events.'
  } finally {
    if (seq === requestSeq) {
      eventsLoading.value = false
      abortCtl = null
    }
  }
}

/** After a create/update/delete: every cached range of this calendar is out of date. */
function reloadAfterChange() {
  const href = calendar.value?.href
  if (href) cache.invalidate(href)
  return loadEvents({ force: true })
}

function clearMonthTimer() {
  if (monthTimer) {
    clearTimeout(monthTimer)
    monthTimer = null
  }
}

function retry() {
  if (calendarError.value) loadCalendar()
  else loadEvents({ force: true })
}

function shiftMonth(n) {
  cursor.value = addMonths(cursor.value, n)
}

function goToday() {
  cursor.value = firstOfMonth(new Date())
  // Today is not delayed: fetch now rather than after the debounce.
  if (monthTimer) {
    clearMonthTimer()
    loadEvents()
  }
}

// The label and grid follow the cursor at once; the fetch waits until the cursor has been still.
watch(cursor, () => {
  if (!hasCalendar.value) return
  clearMonthTimer()
  abortInFlight()
  const { start, end } = gridRange(cursor.value)
  const hit = cache.get(calendar.value.href, start, end)
  if (hit) {
    events.value = hit.events
    eventsError.value = ''
    eventsLoading.value = false
    if (hit.fresh) return
  } else {
    eventsLoading.value = true
    eventsError.value = ''
  }
  monthTimer = setTimeout(() => {
    monthTimer = null
    loadEvents()
  }, MONTH_DEBOUNCE_MS)
})

function openCreate(day) {
  if (!writable.value) return
  dialogError.value = ''
  inviteStatus.value = ''
  dialog.value = { open: true, event: null, day: startOfDay(day || new Date()) }
  loadRecipients()
}

async function searchPeople(q) {
  const { data } = await axios.get(generateUrl(`/apps/projecthub/api/p/${props.projectId}/event-notice/search`), { params: { q } })
  return Array.isArray(data?.people) ? data.people : []
}

async function loadRecipients() {
  if (recipientsLoaded || recipientsLoading.value) return
  recipientsLoading.value = true
  try {
    const { data } = await axios.get(generateUrl(`/apps/projecthub/api/p/${props.projectId}/event-notice/recipients`))
    recipients.value = Array.isArray(data?.defaults) ? data.defaults : []
    canSearchPeople.value = data?.canSearch === true
    recipientsLoaded = true
  } catch {
    recipients.value = []
    canSearchPeople.value = false
  } finally {
    recipientsLoading.value = false
  }
}

async function sendNotices(eventUid, uids) {
  noticeStatus.value = ''
  try {
    const { data } = await axios.post(generateUrl(`/apps/projecthub/api/p/${props.projectId}/event-notice`), { eventUid, uids })
    const sent = Number(data?.sent) || 0
    noticeStatus.value = sent === 1 ? '1 person was emailed.' : `${sent} people were emailed.`
  } catch {
    noticeStatus.value = 'The event was saved, but the emails could not be sent.'
  }
}

function openEvent(ev) {
  dialogError.value = ''
  inviteStatus.value = ''
  dialog.value = { open: true, event: ev, day: null }
  if (writable.value && !ev?.recurring) {
    loadRecipients()
    loadMe()
  }
}

function addressesUrl() {
  return generateUrl(`/apps/projecthub/api/p/${props.projectId}/event-invite/addresses`)
}

async function loadMe() {
  if (meLoaded) return
  try {
    const { data } = await axios.post(addressesUrl(), { uids: [] })
    myEmail.value = typeof data?.me?.email === 'string' ? data.me.email : ''
    meLoaded = true
  } catch {
    myEmail.value = ''
  }
}

// The dialog's { add: [{ uid, displayName }], removeEmails } -> updateIcs attendeeChanges. Addresses
// come from the server, which only resolves people the viewer may invite. Throws a user-facing message.
async function attendeeChangesFor(base, invite) {
  const add = Array.isArray(invite?.add) ? invite.add : []
  const removeEmails = Array.isArray(invite?.removeEmails) ? invite.removeEmails : []
  if (!add.length && !removeEmails.length) return null
  if (add.length > 50) throw new Error('Invite at most 50 people at a time.')
  let people = []
  let organizer = null
  if (add.length) {
    // People found by their whole email address are resolved by that address; the rest by uid
    // (the server only resolves uids the viewer may invite).
    const byEmail = add.filter((p) => p.email)
    const byUid = add.filter((p) => !p.email)
    let data
    try {
      ({ data } = await axios.post(addressesUrl(), { uids: byUid.map((p) => p.uid), emails: byEmail.map((p) => p.email) }))
    } catch {
      throw new Error('Could not look up the people to invite. Try again.')
    }
    const unresolved = (Array.isArray(data?.unresolved) ? data.unresolved : []).map((u) => String(u).toLowerCase())
    if (unresolved.length) {
      const names = [
        ...byUid.filter((p) => unresolved.includes(p.uid.toLowerCase())),
        ...byEmail.filter((p) => unresolved.includes(p.email.toLowerCase())),
      ].map((p) => p.displayName)
      throw new Error(`${names.join(', ') || 'Some people'} cannot be invited (no email address, or not someone you can invite). Untick them and save again.`)
    }
    people = (data?.people || []).map((p) => ({ email: p.email, name: p.displayName }))
    if (!base.organizer) {
      if (!data?.me?.email) throw new Error('Your account has no email address, so invitations cannot be sent.')
      organizer = { email: data.me.email, name: data.me.displayName || '' }
    }
  }
  return { add: people, remove: removeEmails, organizer }
}

// After a conflict: reload the month and reopen the event as it is now.
async function reopenFresh(base) {
  cache.invalidate(calendar.value.href)
  await loadEvents({ force: true })
  const fresh = events.value.find((e) => e.href === base.href)
  if (fresh) dialog.value = { open: true, event: fresh, day: null }
  else dialog.value = { ...dialog.value, open: false }
}

function closeDialog() {
  if (dialogBusy.value) return
  dialog.value = { ...dialog.value, open: false }
}

function showMonthFor(day) {
  cursor.value = firstOfMonth(day)
  view.value = 'agenda'
}

async function onSave(form) {
  if (!writable.value || !hasCalendar.value) return
  dialogBusy.value = true
  dialogError.value = ''
  const base = dialog.value.event
  const payload = base
    ? { ...base, ...form }
    : { href: null, etag: null, uid: null, recurring: false, rrule: null, raw: null, ...form }
  const { notifyUids = [], invite = null, ...fields } = form
  let attendeeChanges = null
  if (base) {
    try {
      attendeeChanges = await attendeeChangesFor(base, invite)
    } catch (e) {
      dialogError.value = e?.message || 'Could not save the event. Try again.'
      dialogBusy.value = false
      return
    }
  }
  let saved
  try {
    saved = await saveEvent(calendar.value.href, {
      ...payload,
      ...fields,
      notifyUids: undefined,
      invite: undefined,
      ...(attendeeChanges ? { attendeeChanges } : {}),
    })
  } catch (e) {
    if (e?.conflict) {
      try {
        await reopenFresh(base)
      } finally {
        dialogError.value = 'Someone else changed this event while you had it open. It has been reloaded: check it and make your changes again.'
        dialogBusy.value = false
      }
      return
    }
    dialogError.value = 'Could not save the event. Try again.'
    dialogBusy.value = false
    return
  }
  try {
    noticeStatus.value = ''
    inviteStatus.value = ''
    if (attendeeChanges) {
      const n = attendeeChanges.add.length
      const m = attendeeChanges.remove.length
      const parts = []
      if (n) parts.push(n === 1 ? 'Calendar invitation sent to 1 person.' : `Calendar invitations sent to ${n} people.`)
      if (m) parts.push(m === 1 ? '1 person was removed and will get a cancellation.' : `${m} people were removed and will get a cancellation.`)
      inviteStatus.value = parts.join(' ')
    }
    if (!base && notifyUids.length && saved?.uid) {
      await sendNotices(saved.uid, notifyUids)
    }
    dialog.value = { ...dialog.value, open: false }
    if (!base && saved) {
      added.value = { open: true, event: saved }
    }
    await reloadAfterChange()
  } finally {
    dialogBusy.value = false
  }
}

async function onRemove() {
  const ev = dialog.value.event
  if (!writable.value || !ev) return
  dialogBusy.value = true
  dialogError.value = ''
  try {
    await deleteEvent(ev.href, ev.etag || undefined)
    dialog.value = { ...dialog.value, open: false }
    await reloadAfterChange()
  } catch {
    dialogError.value = 'Could not delete the event. Try again.'
  } finally {
    dialogBusy.value = false
  }
}

onMounted(loadCalendar)

// KeepAlive: onActivated also fires on the first mount, which loadCalendar already covers.
onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true
    return
  }
  // Quiet only once events have been shown; otherwise it is a normal load (spinner, visible error).
  if (hasCalendar.value) loadEvents({ force: true, background: eventsLoadedOnce })
})

function stopWork() {
  clearMonthTimer()
  abortInFlight()
  eventsLoading.value = false
}

// A Teleport's content stays in <body> when a KeepAlive host deactivates, so close the dialogs.
onDeactivated(() => {
  stopWork()
  dialog.value = { ...dialog.value, open: false }
  added.value = { ...added.value, open: false }
})
onBeforeUnmount(stopWork)
</script>

<template>
  <section class="ph-sched" aria-labelledby="ph-sched-heading">
    <h2 id="ph-sched-heading" class="ph-sr-only">Calendar</h2>

    <div v-if="calendarLoading" class="ph-sched__state" role="status">Loading schedule...</div>

    <div v-else-if="calendarError" class="ph-sched__state" role="alert">
      <p class="ph-sched__error">{{ calendarError }}</p>
      <button type="button" class="ph-sched__btn" @click="retry">Retry</button>
    </div>

    <div v-else-if="!hasCalendar" class="ph-sched__state">
      <p class="ph-sched__empty">This project has no calendar yet.</p>
    </div>

    <template v-else>
      <div class="ph-sched__toolbar">
        <div class="ph-sched__nav">
          <button type="button" class="ph-sched__btn ph-sched__btn--icon" aria-label="Previous month" @click="shiftMonth(-1)">
            <span aria-hidden="true">&lsaquo;</span>
          </button>
          <button type="button" class="ph-sched__btn" @click="goToday">Today</button>
          <button type="button" class="ph-sched__btn ph-sched__btn--icon" aria-label="Next month" @click="shiftMonth(1)">
            <span aria-hidden="true">&rsaquo;</span>
          </button>
          <h3 class="ph-sched__title" aria-live="polite">{{ title }}</h3>
        </div>
        <div class="ph-sched__controls">
          <!-- Labelled dropdown in one container, like the Files - Folders Sort control. -->
          <label class="ph-sched__view">
            <span class="ph-sched__viewlabel">View</span>
            <select v-model="view" aria-label="View schedule">
              <option value="month">as calendar</option>
              <option value="agenda">as list</option>
            </select>
          </label>
          <button v-if="writable" type="button" class="ph-sched__btn ph-sched__btn--primary" @click="openCreate(new Date())">
            Add event
          </button>
        </div>
      </div>

      <p v-if="!writable" class="ph-sched__readonly">Read-only calendar</p>
      <p v-if="eventsLoading" class="ph-sched__status" role="status">Loading events...</p>
      <p v-if="inviteStatus" class="ph-sched__status" role="status">{{ inviteStatus }}</p>
      <div v-if="eventsError" class="ph-sched__state" role="alert">
        <p class="ph-sched__error">{{ eventsError }}</p>
        <button type="button" class="ph-sched__btn" @click="retry">Retry</button>
      </div>

      <MonthGrid
        v-else-if="view === 'month'"
        :cursor="cursor"
        :events="events"
        :can-create="writable"
        @create="openCreate"
        @open="openEvent"
        @more="showMonthFor"
      />
      <AgendaList
        v-else
        :cursor="cursor"
        :events="events"
        @open="openEvent"
      />
    </template>

    <EventDialog
      v-if="dialogUsed || dialog.open"
      :open="dialog.open"
      :event="dialog.event"
      :day="dialog.day"
      :read-only="!writable"
      :calendar-url="calendarUrl"
      :busy="dialogBusy"
      :error="dialogError"
      :recipients="recipients"
      :recipients-loading="recipientsLoading"
      :can-search="canSearchPeople"
      :search-people="searchPeople"
      :my-email="myEmail"
      @close="closeDialog"
      @save="onSave"
      @remove="onRemove"
    />

    <EventAdded
      v-if="addedUsed || added.open"
      :open="added.open"
      :event="added.event"
      :status="noticeStatus"
      @close="added = { open: false, event: null }"
    />
  </section>
</template>

<style scoped>
.ph-sched {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-3, 12px);
  box-sizing: border-box;
  min-width: 0;
  /* Same gutter as the board, files and to-dos views; without it the toolbar
     and grid touch the screen edge and the header above. */
  padding: var(--ph-space-4, 16px);
  color: var(--ph-color-text, var(--color-main-text));
}

.ph-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.ph-sched__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--ph-space-3, 12px);
  padding: var(--ph-space-6, 32px) var(--ph-space-4, 16px);
  text-align: center;
}

.ph-sched__empty,
.ph-sched__readonly,
.ph-sched__status {
  margin: 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-sm, 13px);
}

.ph-sched__error {
  margin: 0;
  color: var(--color-error, #c9302c);
}

.ph-sched__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ph-space-3, 12px);
}

.ph-sched__nav,
.ph-sched__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-2, 8px);
}

.ph-sched__title {
  margin: 0 0 0 var(--ph-space-2, 8px);
  font-size: var(--ph-text-lg, 18px);
  font-weight: 700;
}

.ph-sched__view {
  display: inline-flex;
  align-items: stretch;
  min-height: 44px;
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface, var(--color-main-background));
  overflow: hidden;
}

.ph-sched__viewlabel {
  display: inline-flex;
  align-items: center;
  padding: 0 var(--ph-space-2, 8px) 0 var(--ph-space-3, 12px);
  border-right: 1px solid var(--ph-color-border, var(--color-border));
  font-size: var(--ph-text-sm, 0.875rem);
  font-weight: 700;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-sched__view select {
  min-height: 42px;
  margin: 0;
  padding: 0 var(--ph-space-3, 12px);
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.ph-sched__view:focus-within {
  outline: 2px solid var(--ph-color-link, var(--color-primary-element));
  outline-offset: 1px;
}

.ph-sched__btn {
  min-height: 44px;
  padding: 0 var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface, var(--color-main-background));
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.ph-sched__btn--icon {
  width: 44px;
  padding: 0;
  font-size: 22px;
  line-height: 1;
}

.ph-sched__btn.is-active,
.ph-sched__btn[aria-pressed='true'] {
  background: var(--ph-color-primary-soft, rgba(138, 43, 226, 0.08));
  border-color: var(--ph-color-primary, #8a2be2);
  color: var(--ph-color-primary-hover, #7b27cc);
}

.ph-sched__btn--primary {
  background: var(--ph-color-primary, #8a2be2);
  border-color: var(--ph-color-primary, #8a2be2);
  color: var(--ph-color-primary-contrast, #fff);
}

.ph-sched__btn:hover {
  border-color: var(--ph-color-primary, #8a2be2);
}

.ph-sched__btn--primary:hover {
  background: var(--ph-color-primary-hover, #7b27cc);
}

:focus-visible {
  outline: 2px solid var(--ph-color-primary, #8a2be2);
  outline-offset: 2px;
}

@media (max-width: 600px) {
  .ph-sched__title {
    width: 100%;
    margin: 0;
    order: -1;
  }

  .ph-sched__nav {
    flex-wrap: wrap;
  }

  .ph-sched__controls {
    width: 100%;
    justify-content: space-between;
  }
}
</style>
