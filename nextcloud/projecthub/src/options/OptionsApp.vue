<script setup>
// Group options: per-user notification settings for each project group. Two settings per
// group: Email (email.<id>, shown while app config email_mode lets this person see it) and
// In Nextcloud (notify.<id>: bell, Talk and Deck). Spec: docs/plans/project-notifications-spec.md §2.7.
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { loadState } from '@nextcloud/initial-state'
import { generateUrl } from '@nextcloud/router'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import { fetchOptions, saveAllEmail, saveAllOptions, saveEmailSettings, saveOption } from './api.js'
import { stepBackParticipation } from '../api.js'
import { EMAIL_LEVELS, LEVELS, emailHint, emailLabel, emailOptions, tierStatus } from './levels.js'
import ManageGroups from './ManageGroups.vue'
import { applyNotifyLevel } from './sync.js'

const DEFAULT_CATEGORIES = []
const isAdmin = loadState('projecthub', 'isAdmin', false) === true
// Group options lists Notifications only. Manage groups is a separate page, opened from its own
// admin-only button on the home page (/options/manage), so it is not a tab here.
const SECTIONS = [{ key: 'notifications', label: 'Notifications' }]
const MANAGE = { key: 'manage', label: 'Manage groups' }
const categories = ref(loadState('projecthub', 'categories', DEFAULT_CATEGORIES).map((c) => ({ ...c })))
const adminGroups = loadState('projecthub', 'adminGroups', [])
const SERVICE = { talk: 'Talk', calendar: 'Calendar', deck: 'Deck' }

const groups = reactive(loadState('projecthub', 'groups', []).map((g) => ({ ...g })))
const initialSection = loadState('projecthub', 'section', 'notifications')
const section = ref(SECTIONS.some((s) => s.key === initialSection) || (isAdmin && initialSection === MANAGE.key) ? initialSection : 'notifications')
const error = ref('')
const warnings = reactive({})

// null = email settings hidden for this person.
const initialEmail = loadState('projecthub', 'email', null)
const email = reactive(initialEmail ? { ...initialEmail } : {})
const emailOn = initialEmail !== null && typeof initialEmail === 'object'
const globalOff = computed(() => emailOn && email.global === 'off')

const base = generateUrl('/apps/projecthub/options')
const sectionUrl = (key) => `${base}/${key}`
const label = computed(() => [...SECTIONS, MANAGE].find((s) => s.key === section.value).label)

function select(key) {
  if (key === section.value) return
  section.value = key
  window.history.pushState({ section: key }, '', sectionUrl(key))
}
function onPop() {
  const m = window.location.pathname.match(/\/options\/([a-z]+)\/?$/)
  section.value = m && SECTIONS.some((x) => x.key === m[1]) ? m[1] : 'notifications'
}
onMounted(() => window.addEventListener('popstate', onPop))
onBeforeUnmount(() => window.removeEventListener('popstate', onPop))

const byCategory = computed(() => {
  const keys = categories.value.map((c) => c.key)
  return categories.value
    .map((c) => ({
      ...c,
      items: groups.filter((g) => (keys.includes(g.category) ? g.category : 'other') === c.key),
    }))
    .filter((c) => c.items.length)
})

function onGroupUpdated(updated) {
  const g = groups.find((x) => x.id === updated.id)
  if (g) Object.assign(g, { name: updated.name, category: updated.category })
}

/** Take the server's view of every group (tier, effective email level) after a batch change. */
function refreshFrom(list) {
  for (const fresh of list || []) {
    const g = groups.find((x) => x.id === fresh.id)
    if (g) {
      Object.assign(g, { notify: fresh.notify, email: fresh.email ?? null })
      confirmedNotify[g.id] = fresh.notify
    }
  }
}

function warnFrom(group, result) {
  const failed = Object.entries(result || {})
    .filter(([, v]) => v === 'error')
    .map(([k]) => SERVICE[k] || k)
  if (failed.length) warnings[group.id] = `Saved, but ${failed.join(' and ')} could not be updated`
}

// Last write wins. Each save takes a per-group token; only the newest save may touch the UI or
// start the linked-app sync, and a failed newest save rolls back to the last level the server
// confirmed (not to whatever was showing when that save began).
const notifySeq = {}
const notifyDone = {} // highest token that has been confirmed
const confirmedNotify = {}
const newestFailed = {} // the newest save failed, so the UI is showing the confirmed level

async function commit(group, patch, runSync) {
  const id = group.id
  if (!(id in confirmedNotify)) confirmedNotify[id] = group.notify
  const seq = (notifySeq[id] = (notifySeq[id] || 0) + 1)
  newestFailed[id] = false
  error.value = ''
  delete warnings[id]
  Object.assign(group, patch)
  try {
    const saved = await saveOption(id, patch)
    if (seq > (notifyDone[id] || 0)) {
      notifyDone[id] = seq
      confirmedNotify[id] = saved?.notify || patch.notify
    }
    if (seq !== notifySeq[id]) {
      // An older save landing after the newest one failed is the level the server now holds.
      if (newestFailed[id]) group.notify = confirmedNotify[id]
      return
    }
    if (saved && typeof saved === 'object') {
      if (saved.notify) group.notify = saved.notify
    }
  } catch (e) {
    if (seq !== notifySeq[id]) return
    group.notify = confirmedNotify[id]
    newestFailed[id] = true
    error.value = `Could not save your change for ${group.name}. Please try again.`
    return
  }
  try {
    await runSync()
  } catch (e) {
    warnings[group.id] = 'Saved, but linked apps could not be updated'
  }
}

function setNotify(group, level) {
  return commit(group, { notify: level }, async () => {
    warnFrom(group, await applyNotifyLevel(group, level))
  })
}

// ---- Email, per group ----
const emailBusy = reactive({})

/** level: an email level, or 'default' to delete the override ("Reset to default"). */
async function setEmail(group, level, selectEl) {
  if (!group.email || emailBusy[group.id]) return
  error.value = ''
  emailBusy[group.id] = true
  try {
    const saved = await saveOption(group.id, { email: level })
    if (saved?.email) group.email = saved.email
  } catch (e) {
    error.value = `Could not save the email setting for ${group.name}. Please try again.`
    // The select is uncontrolled while saving; put it back on the stored level.
    if (selectEl) selectEl.value = group.email.level
  } finally {
    emailBusy[group.id] = false
  }
}

// ---- Step back (active members only; the portal re-checks the tier) ----
const stepBackFor = ref(null)
const stepBackBusy = ref(false)
const notes = reactive({})

async function stepBack(group) {
  stepBackBusy.value = true
  error.value = ''
  try {
    await stepBackParticipation(group.id)
    stepBackFor.value = null
    notes[group.id] = 'You are now observing this group.'
    try {
      refreshFrom((await fetchOptions())?.groups)
    } catch (e) {
      // The next page load shows the new tier.
    }
  } catch (e) {
    error.value = e?.response?.data?.message || 'Could not step back. Try again shortly.'
  } finally {
    stepBackBusy.value = false
  }
}

// ---- Person-wide email settings ----
const settingsBusy = ref(false)
const nativeMailFailed = ref(false)

// Same last-write-wins rule, per setting: a response for a setting that has since been saved
// again changes nothing, and a failed newest save restores the last confirmed value.
const settingSeq = {}
const settingDone = {}
const confirmedSettings = { ...email }
let settingsInFlight = 0

async function saveSettings(patch) {
  const keys = Object.keys(patch)
  const mine = {}
  for (const k of keys) mine[k] = (settingSeq[k] = (settingSeq[k] || 0) + 1)
  const newest = (k) => settingSeq[k] === mine[k]
  Object.assign(email, patch)
  settingsInFlight++
  settingsBusy.value = true
  error.value = ''
  try {
    const r = await saveEmailSettings(patch)
    for (const k of keys) {
      if (mine[k] > (settingDone[k] || 0)) {
        settingDone[k] = mine[k]
        confirmedSettings[k] = r?.email && k in r.email ? r.email[k] : patch[k]
      }
    }
    if (r?.email) {
      // Take the server's view, except for settings saved again since this request began.
      for (const [k, v] of Object.entries(r.email)) {
        if (!(k in mine) || newest(k)) email[k] = v
      }
    }
    if (patch.global && newest('global')) {
      // Every group's effective level changes with the global switch.
      try {
        refreshFrom((await fetchOptions())?.groups)
      } catch (e) {
        // Selects stay as they were; they are disabled while email is off.
      }
    }
    return r
  } catch (e) {
    const latest = keys.filter(newest)
    if (!latest.length) return null
    for (const k of latest) email[k] = confirmedSettings[k]
    error.value = 'Could not save your email settings. Please try again.'
    return null
  } finally {
    if (--settingsInFlight === 0) settingsBusy.value = false
  }
}

async function stopNativeMail() {
  nativeMailFailed.value = false
  const r = await saveSettings({ nativeMail: 'off' })
  if (r?.nativeMailError) nativeMailFailed.value = true
}

// ---- Set all groups ----
const bulkLevel = ref('all')
const confirmOff = ref(false)
const bulkBusy = ref(false)
const bulkReport = ref(null) // { level, total, ok, failed: [name] }

function requestBulk() {
  if (bulkBusy.value || !groups.length) return
  if (bulkLevel.value === 'off') {
    confirmOff.value = true
    return
  }
  applyBulk()
}

async function applyBulk() {
  confirmOff.value = false
  const level = bulkLevel.value
  bulkBusy.value = true
  bulkReport.value = null
  error.value = ''
  for (const k of Object.keys(warnings)) delete warnings[k]
  const failed = []
  const ids = groups.map((g) => g.id)
  let results = []
  try {
    const data = await saveAllOptions(level, ids)
    results = data?.results || []
  } catch (e) {
    error.value = 'Could not apply that to all groups. Nothing was changed.'
    bulkBusy.value = false
    return
  }
  const okIds = new Set(results.filter((r) => r.ok).map((r) => r.id))
  for (const g of groups) {
    if (!okIds.has(g.id)) {
      failed.push(g.name)
      continue
    }
    g.notify = level
    confirmedNotify[g.id] = level
    try {
      warnFrom(g, await applyNotifyLevel(g, level))
    } catch (e) {
      warnings[g.id] = 'Saved, but linked apps could not be updated'
    }
  }
  bulkReport.value = { level, total: groups.length, ok: groups.length - failed.length, failed }
  bulkBusy.value = false
}

const emailGroups = computed(() => groups.filter((g) => g.email && g.email.tier !== 'none'))
const bulkEmail = ref('digest')
const confirmEmailOff = ref(false)
const bulkEmailBusy = ref(false)
const bulkEmailReport = ref(null) // { level, total, ok, failed: [name], clamped: [name] }

function requestBulkEmail() {
  if (bulkEmailBusy.value || !emailGroups.value.length) return
  if (bulkEmail.value === 'off') {
    confirmEmailOff.value = true
    return
  }
  applyBulkEmail()
}

async function applyBulkEmail() {
  confirmEmailOff.value = false
  const level = bulkEmail.value
  const targets = emailGroups.value
  bulkEmailBusy.value = true
  bulkEmailReport.value = null
  error.value = ''
  try {
    const data = await saveAllEmail(level, targets.map((g) => g.id))
    refreshFrom(data?.groups)
    const byId = new Map((data?.results || []).map((r) => [r.id, r]))
    const failed = targets.filter((g) => !byId.get(g.id)?.ok).map((g) => g.name)
    const clamped = targets.filter((g) => byId.get(g.id)?.clamped).map((g) => g.name)
    bulkEmailReport.value = { level, total: targets.length, ok: targets.length - failed.length, failed, clamped }
  } catch (e) {
    error.value = 'Could not apply that to all groups. Nothing was changed.'
  } finally {
    bulkEmailBusy.value = false
  }
}
</script>

<template>
  <div class="ph-options">
    <!-- A plain section list: NcAppNavigation brings a collapse toggle this page has no use for. -->
    <nav v-if="section !== 'manage'" class="ph-options__nav" aria-label="Notifications">
      <ul>
        <li v-for="s in SECTIONS" :key="s.key">
          <a
            class="ph-options__navlink"
            :class="{ 'ph-options__navlink--active': section === s.key }"
            :href="sectionUrl(s.key)"
            :aria-current="section === s.key ? 'page' : undefined"
            @click.prevent="select(s.key)">{{ s.label }}</a>
        </li>
      </ul>
    </nav>

    <main class="ph-options__main">
      <h1 class="ph-options__title">{{ label }}</h1>
      <ManageGroups
        v-if="section === 'manage' && isAdmin"
        :groups="adminGroups"
        :categories="categories"
        @update:categories="(list) => (categories = list)"
        @group-updated="onGroupUpdated" />

      <template v-else>
      <p class="ph-options__lead">Choose how much each group notifies you.</p>

      <NcNoteCard v-if="error" type="error">{{ error }}</NcNoteCard>

      <section v-if="emailOn" class="ph-email" aria-labelledby="ph-email-title">
        <h2 id="ph-email-title" class="ph-email__title">Email from your groups</h2>

        <NcNoteCard v-if="email.nativeMailArmed" type="warning">
          <p class="ph-email__native">Nextcloud is also emailing you notifications separately.</p>
          <button type="button" class="ph-manage__btn" :disabled="settingsBusy" @click="stopNativeMail">Let group settings handle email</button>
          <p v-if="nativeMailFailed" class="ph-email__native">That didn't work. Turn off "Send email reminders" in Personal settings → Notifications.</p>
        </NcNoteCard>

        <fieldset class="ph-email__global" :disabled="settingsBusy">
          <legend class="ph-email__legend">Email me about my groups:</legend>
          <label>
            <input type="radio" name="email-global" value="on" :checked="email.global !== 'off'" @change="saveSettings({ global: 'on' })" />
            On
          </label>
          <label>
            <input type="radio" name="email-global" value="off" :checked="email.global === 'off'" @change="saveSettings({ global: 'off' })" />
            Off: stop all group email
          </label>
        </fieldset>

        <label class="ph-email__check">
          <input
            type="checkbox"
            :checked="email.personalNow"
            :disabled="settingsBusy || globalOff"
            @change="saveSettings({ personalNow: $event.target.checked })" />
          Email me right away when someone mentions me, replies to me or assigns me something
        </label>
        <p class="ph-email__note">
          <template v-if="globalOff">All group email is off. In-app notifications still arrive.</template>
          <template v-else>Daily summary arrives around 7:00 AM Eastern, only on days with something new.</template>
        </p>

        <form v-if="emailGroups.length && !globalOff" class="ph-options__bulk ph-email__bulk" @submit.prevent="requestBulkEmail">
          <label for="ph-bulk-email" class="ph-options__bulk-label">Set all groups to:</label>
          <select id="ph-bulk-email" v-model="bulkEmail" :disabled="bulkEmailBusy" @change="confirmEmailOff = false">
            <option v-for="l in EMAIL_LEVELS" :key="l.value" :value="l.value">{{ l.label }}</option>
          </select>
          <button type="submit" class="ph-manage__btn" :disabled="bulkEmailBusy">{{ bulkEmailBusy ? 'Applying…' : 'Apply' }}</button>
          <div v-if="confirmEmailOff" class="ph-options__confirm" role="alertdialog" aria-labelledby="ph-bulk-email-confirm">
            <p id="ph-bulk-email-confirm">Turn email off for all {{ emailGroups.length }} groups? Groups you're active in still send a daily summary.</p>
            <button type="button" class="ph-manage__btn" @click="applyBulkEmail">Yes, turn email off</button>
            <button type="button" class="ph-manage__btn" @click="confirmEmailOff = false">Cancel</button>
          </div>
        </form>
        <div v-if="bulkEmailReport" class="ph-options__bulk-report ph-email__report" role="status">
          <p>
            <template v-if="!bulkEmailReport.failed.length">Saved: email for all {{ bulkEmailReport.total }} groups is now {{ emailLabel(bulkEmailReport.level) }}.</template>
            <template v-else>Saved {{ bulkEmailReport.ok }} of {{ bulkEmailReport.total }} groups. Could not update: {{ bulkEmailReport.failed.join(', ') }}.</template>
          </p>
          <p v-if="bulkEmailReport.clamped.length">You're active in {{ bulkEmailReport.clamped.join(', ') }}, so those still send a daily summary.</p>
        </div>
      </section>

      <form v-if="groups.length" class="ph-options__bulk" @submit.prevent="requestBulk">
        <label for="ph-bulk-level" class="ph-options__bulk-label">{{ emailOn ? 'In Nextcloud, set all groups to:' : 'Set all groups to:' }}</label>
        <select id="ph-bulk-level" v-model="bulkLevel" :disabled="bulkBusy" @change="confirmOff = false">
          <option v-for="l in LEVELS" :key="l.value" :value="l.value">{{ l.label }}</option>
        </select>
        <button type="submit" class="ph-manage__btn" :disabled="bulkBusy">{{ bulkBusy ? 'Applying…' : 'Apply' }}</button>
        <div v-if="confirmOff" class="ph-options__confirm" role="alertdialog" aria-labelledby="ph-bulk-confirm">
          <p id="ph-bulk-confirm">Turn notifications off for all {{ groups.length }} groups?</p>
          <button type="button" class="ph-manage__btn" @click="applyBulk">Yes, turn all off</button>
          <button type="button" class="ph-manage__btn" @click="confirmOff = false">Cancel</button>
        </div>
      </form>
      <div v-if="bulkReport" class="ph-options__bulk-report" role="status">
        <p>
          <template v-if="!bulkReport.failed.length">Saved: all {{ bulkReport.total }} groups are now set to {{ LEVELS.find((l) => l.value === bulkReport.level).label }}.</template>
          <template v-else>Saved {{ bulkReport.ok }} of {{ bulkReport.total }} groups. Could not update: {{ bulkReport.failed.join(', ') }}.</template>
        </p>
      </div>
      <p v-if="!groups.length" class="ph-options__lead">You are not a member of any groups yet.</p>

      <section v-for="c in byCategory" :key="c.key">
        <h2 class="ph-options__cat">{{ c.label }}</h2>
        <ul class="ph-options__list">
          <li v-for="g in c.items" :key="g.id" class="ph-options__row" :data-group="g.id">
            <span class="ph-options__name">
              {{ g.name }}
              <span v-if="emailOn && g.email && tierStatus(g.email.tier)" class="ph-email__tier">{{ tierStatus(g.email.tier) }}</span>
            </span>

            <div v-if="emailOn && g.email && g.email.tier !== 'none'" class="ph-email__row">
              <label :for="`email-${g.id}`" class="ph-email__label">Email:</label>
              <select
                :id="`email-${g.id}`"
                class="ph-email__select"
                :value="g.email.level"
                :disabled="globalOff || emailBusy[g.id]"
                :aria-describedby="`email-hint-${g.id}`"
                @change="setEmail(g, $event.target.value, $event.target)">
                <option v-if="globalOff" value="off">No email (all group email is off)</option>
                <option v-for="l in emailOptions(g.email)" :key="l.value" :value="l.value">{{ l.label }}</option>
                <option v-if="g.email.floor !== 'off'" disabled value="">
                  {{ g.email.tier === 'active' ? 'No email: step back to observing first' : 'No email is not available to chairs' }}
                </option>
              </select>
              <span :id="`email-hint-${g.id}`" class="ph-email__hint">{{ globalOff ? 'all group email is off' : emailHint(g.email) }}</span>
              <button
                v-if="g.email.source !== 'default' && !globalOff"
                type="button"
                class="ph-email__link"
                :disabled="emailBusy[g.id]"
                @click="setEmail(g, 'default')">Reset to default</button>

              <p v-if="g.email.tier === 'active' && !globalOff" class="ph-email__floor">
                Want less?
                <button type="button" class="ph-email__link" @click="stepBackFor = g.id">Step back to observing</button>
                in this group.
              </p>
              <div v-if="stepBackFor === g.id" class="ph-options__confirm" role="alertdialog" :aria-labelledby="`step-back-${g.id}`">
                <p :id="`step-back-${g.id}`">Step back to observing in {{ g.name }}? You'll keep reading along and get a daily summary, but you won't post or edit there.</p>
                <button type="button" class="ph-manage__btn" :disabled="stepBackBusy" @click="stepBack(g)">{{ stepBackBusy ? 'Stepping back…' : 'Step back' }}</button>
                <button type="button" class="ph-manage__btn" :disabled="stepBackBusy" @click="stepBackFor = null">Cancel</button>
              </div>
            </div>
            <p v-else-if="emailOn && g.email" class="ph-email__hint ph-email__row">No group email: you're not in this group's member list.</p>

            <fieldset class="ph-options__radios">
              <legend :class="emailOn ? 'ph-email__label' : 'hidden-visually'">
                <template v-if="emailOn">In Nextcloud:<span class="hidden-visually"> notifications for {{ g.name }}</span></template>
                <template v-else>Notifications for {{ g.name }}</template>
              </legend>
              <label v-for="l in LEVELS" :key="l.value">
                <input
                  type="radio"
                  :name="`notify-${g.id}`"
                  :value="l.value"
                  :checked="g.notify === l.value"
                  @change="setNotify(g, l.value)" />
                {{ l.label }}
              </label>
            </fieldset>

            <p v-if="notes[g.id]" class="ph-email__hint" role="status">{{ notes[g.id] }}</p>
            <p v-if="warnings[g.id]" class="ph-options__warn" role="status">{{ warnings[g.id] }}</p>
          </li>
        </ul>
      </section>
      </template>
    </main>
  </div>
</template>

<style scoped>
.ph-email {
  margin: 0 0 var(--ph-space-5, 24px);
  padding: var(--ph-space-4, 16px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-lg, 12px);
  background: var(--ph-color-surface, var(--color-main-background));
}
.ph-email__title {
  margin: 0 0 var(--ph-space-3, 12px);
  font-size: var(--ph-text-lg, 20px);
  font-weight: 700;
  letter-spacing: -0.01em;
}
.ph-email__global {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-1, 4px) var(--ph-space-4, 16px);
  margin: 0 0 var(--ph-space-2, 8px);
  padding: 0;
  border: 0;
}
.ph-email__legend {
  float: left;
  margin-right: var(--ph-space-2, 8px);
  padding: 0;
  font-weight: 600;
}
.ph-email__global label,
.ph-email__check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  cursor: pointer;
}
.ph-email__note,
.ph-email__native {
  margin: var(--ph-space-1, 4px) 0 var(--ph-space-3, 12px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-sm, 14px);
}
.ph-email__native {
  color: inherit;
  margin: 0 0 var(--ph-space-2, 8px);
}
.ph-email__bulk {
  margin: 0;
}
.ph-email__report p {
  margin: var(--ph-space-2, 8px) 0 0;
}
.ph-email__tier {
  margin-left: var(--ph-space-2, 8px);
  font-size: var(--ph-text-xs, 12px);
  font-weight: 400;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}
.ph-email__row {
  flex-basis: 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-1, 4px) var(--ph-space-3, 12px);
  margin: 0;
}
.ph-email__label {
  font-weight: 600;
  padding: 0;
}
.ph-email__select {
  min-height: 34px;
}
.ph-email__select:focus-visible,
.ph-email__link:focus-visible,
.ph-email input:focus-visible {
  outline: 3px solid var(--ph-focus-ring, #8a2be2);
  outline-offset: 2px;
}
.ph-email__hint {
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}
.ph-email__link {
  min-height: 32px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--ph-color-link, #8a2be2);
  font: inherit;
  font-size: var(--ph-text-sm, 14px);
  text-decoration: underline;
  cursor: pointer;
}
.ph-email__floor {
  flex-basis: 100%;
  margin: 0;
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}
.ph-options__radios .ph-email__label {
  float: left;
  margin-right: var(--ph-space-2, 8px);
}
</style>
