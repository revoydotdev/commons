<script setup>
// Per-group "Notifications" menu button. Same levels, same API and same Talk/Deck
// sync as the Notifications page. Hidden unless the group is in the caller's
// options list (archived groups are never listed). While email settings are shown
// (app config email_mode), an Email group sits above the in-app levels (spec §2.7).
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { generateUrl } from '@nextcloud/router'
import { fetchOptions, saveOption } from '../options/api.js'
import { applyNotifyLevel } from '../options/sync.js'
import { LEVELS, emailLabel, emailOptions } from '../options/levels.js'
import PhIcon from './PhIcon.vue'

const props = defineProps({ projectId: { type: Number, required: true } })

const settingsUrl = generateUrl('/apps/projecthub/options/notifications')
const group = ref(null)
const emailSettings = ref(null)
// The group's email block, or null when hidden or the person is not in the project's member list.
const email = computed(() => (emailSettings.value && group.value?.email && group.value.email.tier !== 'none' ? group.value.email : null))
const globalOff = computed(() => emailSettings.value?.global === 'off')
const open = ref(false)
const status = ref('')
const failed = ref(false)
const btn = ref(null)
const menu = ref(null)
const root = ref(null)
let timer = null
// Last write wins: only the newest save per setting may touch the menu or start the app sync,
// and a failed newest save puts back the last value the server confirmed.
let notifySeq = 0
let notifyDone = 0
let confirmedNotify = null
let newestFailed = false
let emailSeq = 0
let emailDone = 0
let confirmedEmail = null

onMounted(async () => {
  document.addEventListener('click', onDocClick)
  try {
    const data = await fetchOptions()
    group.value = (data?.groups || []).find((g) => g.id === props.projectId) || null
    emailSettings.value = data?.email || null
    confirmedNotify = group.value?.notify
    confirmedEmail = group.value?.email ? { ...group.value.email } : null
  } catch (e) {
    group.value = null
  }
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocClick)
  clearTimeout(timer)
})

function onDocClick(e) {
  if (open.value && root.value && !root.value.contains(e.target)) open.value = false
}

const items = () => Array.from(menu.value?.querySelectorAll('[role="menuitemradio"], [role="menuitem"]') || [])

async function toggle() {
  open.value = !open.value
  if (open.value) {
    await nextTick()
    const list = items()
    ;(list.find((i) => i.getAttribute('aria-checked') === 'true') || list[0])?.focus()
  }
}

function close(refocus = true) {
  open.value = false
  if (refocus) nextTick(() => btn.value?.focus())
}

function onMenuKey(e) {
  const list = items()
  const i = list.indexOf(document.activeElement)
  const go = (el) => {
    e.preventDefault()
    el?.focus()
  }
  if (e.key === 'Escape') {
    e.preventDefault()
    close()
  } else if (e.key === 'ArrowDown') go(list[(i + 1) % list.length])
  else if (e.key === 'ArrowUp') go(list[(i - 1 + list.length) % list.length])
  else if (e.key === 'Home') go(list[0])
  else if (e.key === 'End') go(list[list.length - 1])
  else if (e.key === 'Tab') open.value = false
}

function say(text, isError) {
  status.value = text
  failed.value = isError
  clearTimeout(timer)
  timer = setTimeout(() => (status.value = ''), 4000)
}

async function choose(level) {
  const g = group.value
  close()
  if (!g || level === g.notify) return
  const seq = ++notifySeq
  newestFailed = false
  g.notify = level
  try {
    const saved = await saveOption(g.id, { notify: level })
    if (seq > notifyDone) {
      notifyDone = seq
      confirmedNotify = saved?.notify || level
    }
    if (seq !== notifySeq) {
      if (newestFailed) g.notify = confirmedNotify
      return
    }
    if (saved?.notify) g.notify = saved.notify
  } catch (e) {
    if (seq !== notifySeq) return
    g.notify = confirmedNotify
    newestFailed = true
    say('Could not save. Please try again.', true)
    return
  }
  let sync = {}
  try {
    sync = await applyNotifyLevel(g, level)
  } catch (e) {
    sync = { apps: 'error' }
  }
  const bad = Object.values(sync || {}).includes('error')
  say(bad ? 'Saved, but linked apps could not be updated' : 'Saved', bad)
}

async function chooseEmail(level) {
  const g = group.value
  close()
  if (!g?.email || level === g.email.level) return
  const seq = ++emailSeq
  g.email = { ...g.email, level }
  try {
    const saved = await saveOption(g.id, { email: level })
    if (seq > emailDone) {
      emailDone = seq
      confirmedEmail = saved?.email ? { ...saved.email } : { ...g.email, level }
    }
    if (seq !== emailSeq) return
    if (saved?.email) g.email = saved.email
  } catch (e) {
    if (seq !== emailSeq) return
    g.email = { ...confirmedEmail }
    say('Could not save. Please try again.', true)
    return
  }
  say('Saved', false)
}

// With email shown, the button names the email level: it is the one that reaches the inbox.
const current = () =>
  email.value
    ? globalOff.value ? 'Email off' : emailLabel(email.value.level)
    : LEVELS.find((l) => l.value === group.value?.notify)?.label || ''
</script>

<template>
  <div v-if="group" ref="root" class="ph-notify">
    <button
      ref="btn"
      type="button"
      class="ph-btn ph-notify__btn"
      aria-haspopup="menu"
      :aria-expanded="open ? 'true' : 'false'"
      @click="toggle"
    >
      <PhIcon class="ph-btn__icon" name="bell" :size="18" />
      <span>Notifications</span>
      <span class="ph-notify__current">{{ current() }}</span>
    </button>
    <ul v-if="open" ref="menu" class="ph-notify__menu" role="menu" aria-label="Notifications for this group" @keydown="onMenuKey">
      <template v-if="email">
        <li role="none">
          <span id="ph-notify-email" class="ph-notify__heading">Email</span>
          <ul class="ph-notify__group" role="group" aria-labelledby="ph-notify-email">
            <li v-if="globalOff" role="none">
              <a role="menuitem" class="ph-notify__item" :href="settingsUrl">All group email is off. Change it in settings</a>
            </li>
            <template v-else>
              <li v-for="l in emailOptions(email)" :key="l.value" role="none">
                <button
                  type="button"
                  role="menuitemradio"
                  class="ph-notify__item"
                  :aria-checked="email.level === l.value ? 'true' : 'false'"
                  @click="chooseEmail(l.value)"
                >
                  <span class="ph-notify__tick" aria-hidden="true">{{ email.level === l.value ? '✓' : '' }}</span>
                  {{ l.label }}
                </button>
              </li>
              <li v-if="email.tier === 'active'" role="none">
                <a role="menuitem" class="ph-notify__item ph-notify__more" :href="settingsUrl">Want less? Step back to observing</a>
              </li>
            </template>
          </ul>
        </li>
        <li role="separator" class="ph-notify__sep" />
      </template>
      <li role="none">
        <span v-if="email" id="ph-notify-app" class="ph-notify__heading">In Nextcloud</span>
        <ul class="ph-notify__group" role="group" :aria-labelledby="email ? 'ph-notify-app' : undefined" :aria-label="email ? undefined : 'In Nextcloud'">
          <li v-for="l in LEVELS" :key="l.value" role="none">
            <button
              type="button"
              role="menuitemradio"
              class="ph-notify__item"
              :aria-checked="group.notify === l.value ? 'true' : 'false'"
              @click="choose(l.value)"
            >
              <span class="ph-notify__tick" aria-hidden="true">{{ group.notify === l.value ? '✓' : '' }}</span>
              {{ l.label }}
            </button>
          </li>
        </ul>
      </li>
    </ul>
    <span class="ph-notify__status" :class="{ 'ph-notify__status--error': failed }" role="status" aria-live="polite">{{ status }}</span>
  </div>
</template>

<style scoped>
.ph-notify {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
}
.ph-notify__btn {
  box-sizing: border-box;
  min-height: 40px;
  padding: 0 var(--ph-space-4, 16px);
  display: inline-flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-lg, var(--border-radius-large, 12px));
  background: var(--ph-color-surface-raised, var(--color-main-background));
  box-shadow: var(--ph-shadow-card, none);
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
  font-size: var(--ph-text-sm, 14px);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}
.ph-notify__current {
  font-weight: 400;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}
.ph-notify__menu {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 20;
  min-width: 100%;
  margin: 0;
  padding: var(--ph-space-1, 4px);
  list-style: none;
  background: var(--ph-color-surface-raised, var(--color-main-background));
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 12px);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
}
.ph-notify__item {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  width: 100%;
  min-height: 40px;
  padding: 0 var(--ph-space-3, 12px);
  border: 0;
  border-radius: var(--ph-radius-sm, 8px);
  background: transparent;
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
  font-size: var(--ph-text-sm, 14px);
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
a.ph-notify__item {
  box-sizing: border-box;
  text-decoration: none;
  white-space: normal;
}
.ph-notify__group {
  margin: 0;
  padding: 0;
  list-style: none;
}
.ph-notify__heading {
  display: block;
  padding: var(--ph-space-2, 8px) var(--ph-space-3, 12px) var(--ph-space-1, 4px);
  font-size: var(--ph-text-xs, 12px);
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}
.ph-notify__sep {
  margin: var(--ph-space-1, 4px) 0;
  border-top: 1px solid var(--ph-color-border, var(--color-border));
}
.ph-notify__more {
  color: var(--ph-color-link, var(--color-primary-element));
}
.ph-notify__item:hover,
.ph-notify__item[aria-checked='true'] {
  background: var(--ph-color-primary-soft, var(--color-primary-element-light));
}
.ph-notify__item:focus-visible,
.ph-notify__btn:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}
.ph-notify__tick {
  width: 1em;
  color: var(--ph-color-primary, var(--color-primary-element));
}
.ph-notify__status {
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}
.ph-notify__status--error {
  color: var(--ph-color-error, var(--color-error));
}
@media (max-width: 599px) {
  /* Never wider than the screen: anchor to the button's right edge, not its left. */
  .ph-notify__menu {
    left: auto;
    right: 0;
    max-width: calc(100vw - 2 * var(--ph-space-4, 16px));
  }
  .ph-notify {
    flex: 1 1 auto;
  }
  .ph-notify__btn {
    flex: 1 1 auto;
    justify-content: center;
    min-height: 44px;
  }
}
</style>
