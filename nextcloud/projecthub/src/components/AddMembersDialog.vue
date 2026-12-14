<script setup>
// Add members to a project from Nextcloud users who are not yet members. Search is
// debounced; selections are chips; partial failures keep the failed users selected.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useFocusTrap } from '../lib/useFocusTrap.js'
import { addMembers, fetchMemberCandidates } from '../api.js'

const props = defineProps({
  projectId: { type: [Number, String], required: true },
})
const emit = defineEmits(['close', 'members-changed'])

const SEARCH_DELAY = 300

const query = ref('')
const candidates = ref([])
const searchState = ref('loading') // loading | ready | error
const searchError = ref('')
const selected = ref([]) // [{uid, displayName}]
const busy = ref(false)
const errorMsg = ref('')
const statusMsg = ref('')

const root = ref(null)
const heading = ref(null)
let downOnScrim = false
let timer = null
let seq = 0

const label = (u) => u.displayName || u.uid
const isSelected = (uid) => selected.value.some((u) => u.uid === uid)

function toggle(user) {
  if (isSelected(user.uid)) {
    selected.value = selected.value.filter((u) => u.uid !== user.uid)
  } else {
    selected.value = [...selected.value, { uid: user.uid, displayName: label(user) }]
  }
}
function unselect(uid) {
  selected.value = selected.value.filter((u) => u.uid !== uid)
}

async function search() {
  const mine = ++seq
  searchState.value = 'loading'
  searchError.value = ''
  try {
    const data = await fetchMemberCandidates(props.projectId, query.value.trim())
    if (mine !== seq) return
    candidates.value = data.users || []
    searchState.value = 'ready'
  } catch (e) {
    if (mine !== seq) return
    candidates.value = []
    searchState.value = 'error'
    searchError.value = e?.response?.status === 403
      ? 'You are not allowed to add members to this project.'
      : 'Could not search for users. Try again.'
  }
}

watch(query, () => {
  clearTimeout(timer)
  timer = setTimeout(search, SEARCH_DELAY)
})

async function addSelected() {
  if (!selected.value.length || busy.value) return
  busy.value = true
  errorMsg.value = ''
  statusMsg.value = ''
  const names = new Map(selected.value.map((u) => [u.uid, u.displayName]))
  try {
    const data = await addMembers(props.projectId, selected.value.map((u) => u.uid))
    const results = data.results || []
    const added = new Set(results.filter((r) => r.ok).map((r) => r.uid))
    const failed = results.filter((r) => !r.ok)
    selected.value = selected.value.filter((u) => !added.has(u.uid))
    candidates.value = candidates.value.filter((u) => !added.has(u.uid))
    if (added.size) {
      statusMsg.value = `Added ${added.size} ${added.size === 1 ? 'member' : 'members'}.`
      if ((data.pending || []).length) {
        statusMsg.value += ' They will appear in the list once Nextcloud syncs the group (up to an hour).'
      }
      emit('members-changed', { members: data.members || [], memberTotal: data.memberTotal ?? 0, tiers: data.tiers })
    }
    if (failed.length) {
      const detail = failed
        .map((r) => `${names.get(r.uid) || r.uid} (${r.error || 'unknown error'})`)
        .join('; ')
      errorMsg.value = `Could not add: ${detail}`
    }
  } catch (e) {
    errorMsg.value = e?.response?.status === 403
      ? 'You are not allowed to add members to this project.'
      : 'Could not add members. Try again.'
  } finally {
    busy.value = false
  }
}

// Tab wrap, Escape and focus return live in useFocusTrap. Escape does nothing mid-save,
// so a half-finished add cannot be dismissed out from under the request.
useFocusTrap(root, {
  onEscape: () => { if (!busy.value) emit('close') },
  initialFocus: heading,
})
function scrimDown(e) { downOnScrim = e.target === e.currentTarget }
function scrimClick(e) {
  if (downOnScrim && e.target === e.currentTarget) emit('close')
  downOnScrim = false
}

onMounted(() => {
  search()
})
onBeforeUnmount(() => {
  clearTimeout(timer)
  seq++
})
</script>

<template>
  <div ref="root" class="ph-amd__scrim" @mousedown="scrimDown" @click="scrimClick">
    <div class="ph-amd" role="dialog" aria-modal="true" aria-labelledby="ph-amd-title" :aria-busy="busy ? 'true' : 'false'">
      <h3 id="ph-amd-title" ref="heading" class="ph-amd__title" tabindex="-1">Add New Members</h3>

      <label class="ph-amd__label" for="ph-amd-search">Search Nextcloud users</label>
      <input
        id="ph-amd-search"
        v-model="query"
        class="ph-amd__input"
        type="search"
        autocomplete="off"
        placeholder="Name or username"
      />

      <div class="ph-amd__results" aria-live="polite">
        <p v-if="searchState === 'loading'" class="ph-amd__muted">Searching…</p>
        <p v-else-if="searchState === 'error'" class="ph-amd__error" role="alert">{{ searchError }}</p>
        <p v-else-if="!candidates.length" class="ph-amd__muted">No matching users</p>
        <ul v-else class="ph-amd__list">
          <li v-for="u in candidates" :key="u.uid">
            <label class="ph-amd__check">
              <input type="checkbox" :checked="isSelected(u.uid)" @change="toggle(u)" />
              <span class="ph-amd__name">{{ label(u) }}</span>
              <span class="ph-amd__uid">{{ u.uid }}</span>
            </label>
          </li>
        </ul>
      </div>

      <div class="ph-amd__selected">
        <p class="ph-amd__label">Selected</p>
        <p v-if="!selected.length" class="ph-amd__muted">No one selected yet</p>
        <ul v-else class="ph-amd__chips" aria-label="Selected users">
          <li v-for="u in selected" :key="u.uid" class="ph-amd__chip">
            <span>{{ u.displayName }}</span>
            <button type="button" class="ph-amd__chip-remove" :aria-label="`Remove ${u.displayName}`" @click="unselect(u.uid)">
              <span aria-hidden="true">×</span>
            </button>
          </li>
        </ul>
      </div>

      <p v-if="errorMsg" class="ph-amd__error" role="alert">{{ errorMsg }}</p>
      <p v-if="statusMsg" class="ph-amd__success" role="status">{{ statusMsg }}</p>

      <div class="ph-amd__actions">
        <button type="button" class="ph-amd__btn" @click="emit('close')">Cancel</button>
        <button
          type="button"
          class="ph-amd__btn ph-amd__btn--primary"
          :disabled="!selected.length || busy"
          @click="addSelected"
        >Add</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ph-amd__scrim {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--ph-space-4, 16px);
  background: rgba(0, 0, 0, 0.5);
}

.ph-amd {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-3, 12px);
  width: 100%;
  max-width: 480px;
  max-height: 90vh;
  overflow-y: auto;
  padding: var(--ph-space-5, 20px);
  border-radius: var(--ph-radius-lg, var(--border-radius-large, 12px));
  border: 1px solid var(--ph-color-border, var(--color-border));
  background: var(--ph-color-surface-raised, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  box-shadow: var(--ph-shadow-card, none);
  font-family: var(--ph-font-body, var(--font-face));
  font-size: var(--ph-text-md, 15px);
}

.ph-amd__title {
  margin: 0;
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-lg, 16px);
  font-weight: 700;
  line-height: 1.25;
}

.ph-amd__title:focus {
  outline: none;
}

.ph-amd__label {
  margin: 0;
  font-size: var(--ph-text-sm, 14px);
  font-weight: 600;
}

.ph-amd__input {
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  padding: 0 var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, var(--border-radius, 8px));
  background: var(--ph-color-surface, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
}

.ph-amd__results {
  max-height: 240px;
  overflow-y: auto;
}

.ph-amd__list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.ph-amd__check {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  min-height: 40px;
  cursor: pointer;
}

.ph-amd__name {
  font-weight: 600;
}

.ph-amd__uid,
.ph-amd__muted {
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-amd__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ph-space-2, 8px);
  margin: 0;
  padding: 0;
  list-style: none;
}

.ph-amd__chip {
  display: inline-flex;
  align-items: center;
  gap: var(--ph-space-1, 4px);
  padding: 0 var(--ph-space-1, 4px) 0 var(--ph-space-3, 12px);
  min-height: 32px;
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-primary-soft, var(--color-primary-element-light));
  color: var(--ph-color-link, var(--color-primary-element));
  font-size: var(--ph-text-sm, 14px);
}

.ph-amd__chip-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.ph-amd__error {
  margin: 0;
  color: var(--ph-color-error, var(--color-error));
  font-size: var(--ph-text-sm, 14px);
}

.ph-amd__success {
  margin: 0;
  color: var(--ph-color-success, var(--color-success));
  font-size: var(--ph-text-sm, 14px);
}

.ph-amd__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--ph-space-2, 8px);
}

.ph-amd__btn {
  box-sizing: border-box;
  min-height: 40px;
  padding: 0 var(--ph-space-4, 16px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
  font-size: var(--ph-text-sm, 14px);
  font-weight: 600;
  cursor: pointer;
}

.ph-amd__btn--primary {
  background: var(--ph-color-primary, var(--color-primary-element));
  border-color: var(--ph-color-primary, var(--color-primary-element));
  color: var(--ph-color-on-primary, var(--color-primary-element-text, #fff));
}

.ph-amd__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ph-amd__btn:focus-visible,
.ph-amd__input:focus-visible,
.ph-amd__chip-remove:focus-visible,
.ph-amd__check input:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

@media (max-width: 599px) {
  .ph-amd__btn {
    flex: 1 1 0;
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ph-amd__btn {
    transition: none;
  }
}
</style>
