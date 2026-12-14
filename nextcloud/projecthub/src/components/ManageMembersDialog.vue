<script setup>
// Current project members with per-row removal. Removal is confirmed inline, the acting
// admin's own row has no remove control, and the last remaining member cannot be removed.
// The server enforces the same guards; this just keeps the UI honest.
import { onMounted, ref, computed } from 'vue'
import { useFocusTrap } from '../lib/useFocusTrap.js'
import { fetchProjectMembers, removeMembers } from '../api.js'

const props = defineProps({
  projectId: { type: [Number, String], required: true },
})
const emit = defineEmits(['close', 'members-changed'])

const members = ref([])
const self = ref('')
const state = ref('loading') // loading | ready | error
const loadError = ref('')
const confirming = ref(null) // uid awaiting confirmation
const busy = ref(false)
const errorMsg = ref('')
const statusMsg = ref('')

const root = ref(null)
const heading = ref(null)
let downOnScrim = false

const label = (u) => u.displayName || u.uid
const isSelf = (u) => u.uid.toLowerCase() === self.value.toLowerCase()
const isLast = computed(() => members.value.length <= 1)
const canRemove = (u) => !isSelf(u) && !isLast.value
const confirmingUser = computed(() => members.value.find((u) => u.uid === confirming.value) || null)

async function load() {
  state.value = 'loading'
  try {
    const data = await fetchProjectMembers(props.projectId)
    members.value = data.members || []
    self.value = data.self || ''
    state.value = 'ready'
  } catch (e) {
    state.value = 'error'
    loadError.value = e?.response?.status === 403
      ? 'You are not allowed to manage members of this project.'
      : 'Could not load the member list. Try again.'
  }
}

function ask(u) {
  errorMsg.value = ''
  statusMsg.value = ''
  confirming.value = u.uid
}
function cancel() { confirming.value = null }

async function confirmRemove() {
  const u = confirmingUser.value
  if (!u || busy.value) return
  busy.value = true
  errorMsg.value = ''
  statusMsg.value = ''
  try {
    const data = await removeMembers(props.projectId, [u.uid])
    const r = (data.results || []).find((x) => x.uid === u.uid)
    if (data.members) members.value = data.members
    if (r && r.ok) {
      statusMsg.value = `Removed ${label(u)}.`
      emit('members-changed', { members: data.headerMembers || [], memberTotal: data.memberTotal ?? 0, tiers: data.tiers })
    } else {
      errorMsg.value = `Could not remove ${label(u)} (${r?.error || 'unknown error'}).`
    }
  } catch (e) {
    const s = e?.response?.status
    errorMsg.value = e?.response?.data?.error
      || (s === 403 ? 'You are not allowed to remove members from this project.' : 'Could not remove the member. Try again.')
  } finally {
    confirming.value = null
    busy.value = false
  }
}

// Tab wrap, Escape and focus return live in useFocusTrap. Escape backs out of the remove
// confirmation first, then closes; it does nothing while a removal is in flight.
useFocusTrap(root, {
  onEscape: () => {
    if (busy.value) return
    if (confirming.value) cancel()
    else emit('close')
  },
  initialFocus: heading,
})
function scrimDown(e) { downOnScrim = e.target === e.currentTarget }
function scrimClick(e) {
  if (downOnScrim && e.target === e.currentTarget) emit('close')
  downOnScrim = false
}

onMounted(() => {
  load()
})
</script>

<template>
  <div ref="root" class="ph-mmd__scrim" @mousedown="scrimDown" @click="scrimClick">
    <div class="ph-mmd" role="dialog" aria-modal="true" aria-labelledby="ph-mmd-title" :aria-busy="busy ? 'true' : 'false'">
      <h3 id="ph-mmd-title" ref="heading" class="ph-mmd__title" tabindex="-1">Manage Members</h3>

      <p v-if="state === 'loading'" class="ph-mmd__muted">Loading members…</p>
      <p v-else-if="state === 'error'" class="ph-mmd__error" role="alert">{{ loadError }}</p>
      <template v-else>
        <p v-if="isLast" class="ph-mmd__muted">A project must keep at least one member, so the last member cannot be removed.</p>
        <p v-if="!members.length" class="ph-mmd__muted">No members found</p>
        <ul v-else class="ph-mmd__list" aria-label="Project members">
          <li v-for="u in members" :key="u.uid" class="ph-mmd__row">
            <span class="ph-mmd__who">
              <span class="ph-mmd__name">{{ label(u) }}</span>
              <span class="ph-mmd__uid">{{ u.uid }}<template v-if="isSelf(u)"> (you)</template></span>
            </span>
            <button
              v-if="canRemove(u) && confirming !== u.uid"
              type="button"
              class="ph-mmd__btn ph-mmd__btn--danger"
              :disabled="busy"
              :aria-label="`Remove ${label(u)}`"
              @click="ask(u)"
            >Remove</button>
          </li>
        </ul>

        <div v-if="confirmingUser" class="ph-mmd__confirm" role="alertdialog" aria-labelledby="ph-mmd-confirm">
          <p id="ph-mmd-confirm" class="ph-mmd__confirm-text">
            Remove {{ label(confirmingUser) }} from this project? They lose access to its files, chat and board.
          </p>
          <div class="ph-mmd__actions">
            <button type="button" class="ph-mmd__btn" :disabled="busy" @click="cancel">Keep</button>
            <button type="button" class="ph-mmd__btn ph-mmd__btn--danger-solid" :disabled="busy" @click="confirmRemove">Remove member</button>
          </div>
        </div>
      </template>

      <p v-if="errorMsg" class="ph-mmd__error" role="alert">{{ errorMsg }}</p>
      <p v-if="statusMsg" class="ph-mmd__success" role="status">{{ statusMsg }}</p>

      <div class="ph-mmd__actions">
        <button type="button" class="ph-mmd__btn" @click="emit('close')">Close</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ph-mmd__scrim {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--ph-space-4, 16px);
  background: rgba(0, 0, 0, 0.5);
}

.ph-mmd {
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

.ph-mmd__title {
  margin: 0;
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-lg, 16px);
  font-weight: 700;
  line-height: 1.25;
}

.ph-mmd__title:focus { outline: none; }

.ph-mmd__list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 320px;
  overflow-y: auto;
}

.ph-mmd__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--ph-space-2, 8px);
  min-height: 44px;
  border-bottom: 1px solid var(--ph-color-border, var(--color-border));
}

.ph-mmd__who {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ph-space-2, 8px);
  min-width: 0;
}

.ph-mmd__name { font-weight: 600; }

.ph-mmd__uid,
.ph-mmd__muted {
  margin: 0;
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-mmd__confirm {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  padding: var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-error, var(--color-error));
  border-radius: var(--ph-radius-md, var(--border-radius, 8px));
}

.ph-mmd__confirm-text { margin: 0; }

.ph-mmd__error {
  margin: 0;
  color: var(--ph-color-error, var(--color-error));
  font-size: var(--ph-text-sm, 14px);
}

.ph-mmd__success {
  margin: 0;
  color: var(--ph-color-success, var(--color-success));
  font-size: var(--ph-text-sm, 14px);
}

.ph-mmd__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--ph-space-2, 8px);
}

.ph-mmd__btn {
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

.ph-mmd__btn--danger {
  color: var(--ph-color-error, var(--color-error));
  border-color: var(--ph-color-error, var(--color-error));
}

.ph-mmd__btn--danger-solid {
  background: var(--ph-color-error, var(--color-error));
  border-color: var(--ph-color-error, var(--color-error));
  color: #fff;
}

.ph-mmd__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ph-mmd__btn:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

@media (max-width: 599px) {
  .ph-mmd__btn {
    min-height: 44px;
  }
}
</style>
