<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import AvatarStack from './AvatarStack.vue'
import AddMembersDialog from './AddMembersDialog.vue'
import ManageMembersDialog from './ManageMembersDialog.vue'
import NotifyMenu from './NotifyMenu.vue'
import { fetchParticipation, requestParticipation, stepBackParticipation } from '../api.js'

const props = defineProps({
  project: { type: Object, required: true },
  // The viewer ({ uid, displayName }), so their own status change moves them between rows.
  me: { type: Object, default: null },
})
const emit = defineEmits(['members-changed'])

// Member rows: Chair(s), Active, and (admins and chairs only; the server sends null to
// everyone else) Observers. The server builds Active/Observers from the groups, chairs excluded.
const chairs = computed(() => props.project.chairs || [])
const chairsTitle = computed(() => (chairs.value.length === 1 ? 'Chair' : 'Chairs'))
const emptyRow = () => ({ members: [], total: 0 })
const active = ref(props.project.tiers?.active || emptyRow())
const observers = ref(props.project.tiers?.observers ?? null)
watch(() => props.project.tiers, (t) => {
  if (!t) return
  active.value = t.active || emptyRow()
  observers.value = t.observers ?? null
})

// Move the viewer between the Active and Observers rows after they change their own status.
function moveMe(toActive) {
  const me = props.me
  if (!me?.uid) return
  const drop = (row) => (row ? {
    members: row.members.filter((m) => m.uid !== me.uid),
    total: Math.max(0, row.total - (row.members.some((m) => m.uid === me.uid) ? 1 : 0)),
  } : row)
  const add = (row) => {
    const members = [...row.members, { uid: me.uid, displayName: me.displayName || me.uid }]
      .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }))
    return { members, total: row.total + 1 }
  }
  if (toActive) {
    observers.value = drop(observers.value)
    active.value = add(drop(active.value))
  } else {
    active.value = drop(active.value)
    if (observers.value) observers.value = add(drop(observers.value))
  }
}

const showAddMembers = ref(false)
const addMembersBtn = ref(null)
function openAddMembers() {
  showAddMembers.value = true
}
// Focus goes back to the opener once the dialog has unmounted.
function closeAddMembers() {
  showAddMembers.value = false
  nextTick(() => addMembersBtn.value?.focus())
}
const showManageMembers = ref(false)
const manageMembersBtn = ref(null)
function closeManageMembers() {
  showManageMembers.value = false
  nextTick(() => manageMembersBtn.value?.focus())
}
function onMembersChanged(payload) {
  emit('members-changed', payload)
}

// "Change My Status to Active" / "… to Observing", top left where Notifications used to be.
// Observers become active at once (self-serve since 2026-12-02; admins and chairs get an FYI
// email); active members can step back after a confirm. Chairs see neither.
// Admins see "to Active" too (so they see what members see), but it is vestigial: clicking it
// only explains that they already have full access, and calls nothing.
const tier = ref(props.project.myTier || '')
const requestPending = ref(false)
const participationBusy = ref(false)
const participationNote = ref('')
const participationError = ref('')
const confirmingStepBack = ref(false)
const stepBackBtn = ref(null)
const errorText = (e, fallback) => e?.response?.data?.error || fallback

onMounted(async () => {
  if (tier.value !== 'observer') return
  try {
    const r = await fetchParticipation(props.project.id)
    requestPending.value = r?.status === 'pending'
  } catch {
    // Unknown: leave the button usable; a repeat request is idempotent server-side.
  }
})

async function askToParticipate() {
  if (tier.value === 'admin') {
    participationNote.value = 'As an admin you already have full access to this group, so there is nothing to join.'
    return
  }
  participationBusy.value = true
  participationError.value = ''
  try {
    const r = await requestParticipation(props.project.id)
    if (r?.status === 'active') {
      tier.value = 'active'
      requestPending.value = false
      moveMe(true)
      participationNote.value = 'You are now an active member of this group.'
    } else {
      // An older portal that still moderates requests.
      requestPending.value = true
      participationNote.value = 'Request sent. The admins and chairs of this group have been emailed.'
    }
  } catch (e) {
    participationError.value = errorText(e, 'Could not make you active. Try again shortly.')
  } finally {
    participationBusy.value = false
  }
}

function cancelStepBack() {
  confirmingStepBack.value = false
  nextTick(() => stepBackBtn.value?.focus())
}

async function confirmStepBack() {
  participationBusy.value = true
  participationError.value = ''
  try {
    await stepBackParticipation(props.project.id)
    confirmingStepBack.value = false
    tier.value = 'observer'
    requestPending.value = false
    moveMe(false)
    participationNote.value = 'You are now observing this group.'
  } catch (e) {
    participationError.value = errorText(e, 'Could not step back. Try again shortly.')
  } finally {
    participationBusy.value = false
  }
}
</script>

<template>
  <header class="ph-header">
    <nav class="ph-header__nav" aria-label="Project navigation">
      <!-- Pinning lives on the home page cards only (removed here 2026-12-02). -->
      <template v-if="tier === 'observer' || tier === 'active' || tier === 'admin'">
        <button
          v-if="tier === 'observer' || tier === 'admin'"
          type="button"
          class="ph-btn ph-participate"
          :disabled="requestPending || participationBusy"
          @click="askToParticipate"
        >
          <span>{{ requestPending ? 'Participation requested' : 'Change My Status to Active' }}</span>
        </button>
        <button
          v-else-if="!confirmingStepBack"
          ref="stepBackBtn"
          type="button"
          class="ph-btn ph-participate"
          @click="confirmingStepBack = true"
        >
          <span>Change My Status to Observing</span>
        </button>
      </template>
      <NotifyMenu :project-id="project.id" />
    </nav>
    <div v-if="confirmingStepBack" class="ph-header__confirm" role="group" aria-labelledby="ph-stepback-q">
      <p id="ph-stepback-q" class="ph-header__confirm-text">
        Change your status to observing? You will keep read access, and the admins and chairs will be told.
      </p>
      <button type="button" class="ph-btn" :disabled="participationBusy" @click="confirmStepBack">
        <span>Change to Observing</span>
      </button>
      <button type="button" class="ph-link-btn" :disabled="participationBusy" @click="cancelStepBack">
        Cancel
      </button>
    </div>
    <p v-if="participationNote" class="ph-header__note" role="status">{{ participationNote }}</p>
    <p v-if="participationError" class="ph-pin-error" role="alert">{{ participationError }}</p>
    <div class="ph-header__row">
      <div class="ph-header__text">
        <h1 class="ph-header__title"><span v-if="project.emoji" class="ph-header__emoji" aria-hidden="true">{{ project.emoji }}</span>{{ project.name }}</h1>
        <p v-if="project.description" class="ph-header__desc">{{ project.description }}</p>
      </div>
    </div>
    <div class="ph-header__members">
      <div class="ph-header__members-head">
        <h3 class="ph-header__members-title">Members</h3>
        <button
          v-if="project.canAddMembers === true || project.canManageMembers === true"
          ref="addMembersBtn"
          type="button"
          class="ph-btn ph-header__add-members"
          aria-haspopup="dialog"
          @click="openAddMembers"
        >
          <span>Add New Members</span>
        </button>
        <button
          v-if="project.canManageMembers === true"
          ref="manageMembersBtn"
          type="button"
          class="ph-btn ph-header__add-members"
          aria-haspopup="dialog"
          @click="showManageMembers = true"
        >
          <span>Manage Members</span>
        </button>
      </div>
      <section v-if="chairs.length" class="ph-header__group" aria-labelledby="ph-chairs-title">
        <h4 id="ph-chairs-title" class="ph-header__group-title">{{ chairsTitle }}</h4>
        <AvatarStack :members="chairs" :total="chairs.length" :label="chairsTitle.toLowerCase()" />
      </section>
      <section class="ph-header__group" aria-labelledby="ph-active-title">
        <h4 id="ph-active-title" class="ph-header__group-title">Active</h4>
        <AvatarStack v-if="active.total" :members="active.members" :total="active.total" label="active members" />
        <p v-else class="ph-header__empty">No active members yet.</p>
      </section>
      <section v-if="observers" class="ph-header__group" aria-labelledby="ph-observers-title">
        <h4 id="ph-observers-title" class="ph-header__group-title">Observers</h4>
        <AvatarStack v-if="observers.total" :members="observers.members" :total="observers.total" label="observers" />
        <p v-else class="ph-header__empty">No observers.</p>
      </section>
    </div>
    <AddMembersDialog
      v-if="showAddMembers"
      :project-id="project.id"
      @close="closeAddMembers"
      @members-changed="onMembersChanged"
    />
    <ManageMembersDialog
      v-if="showManageMembers"
      :project-id="project.id"
      @close="closeManageMembers"
      @members-changed="onMembersChanged"
    />
  </header>
</template>

<style scoped>
.ph-header {
  max-width: 1200px;
  margin: 0 auto;
  padding: var(--ph-space-4, 16px) var(--ph-space-4, 16px) var(--ph-space-6, 24px);
  box-sizing: border-box;
  font-family: var(--ph-font-body, var(--font-face));
  color: var(--ph-color-text, var(--color-main-text));
}

/* Status button, then Notifications, above the title (the way back to all groups is in the header bar). */
.ph-header__nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-3, 12px);
}

.ph-header__nav .ph-btn {
  border-radius: var(--ph-radius-lg, var(--border-radius-large, 12px));
  box-shadow: var(--ph-shadow-card, none);
}

/* Members row: the same card treatment as the tool cards. */
.ph-header__members {
  margin-top: var(--ph-space-3, 12px);
  padding: var(--ph-space-3, 12px) var(--ph-space-4, 16px);
  box-sizing: border-box;
  border-radius: var(--ph-radius-lg, var(--border-radius-large, 12px));
  background: var(--ph-color-surface-raised, var(--color-main-background));
  border: 1px solid var(--ph-color-border, var(--color-border));
  box-shadow: var(--ph-shadow-card, none);
}

.ph-header__members-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
  margin-bottom: var(--ph-space-3, 12px);
}

/* Same type as the tool card titles. The auto right margin keeps the member buttons
   together and flush right (Add New Members, then Manage Members), however many show. */
.ph-header__members-title {
  min-width: 0;
  margin: 0 auto 0 0;
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-lg, 16px);
  font-weight: 700;
  line-height: 1.25;
  color: var(--ph-color-text, var(--color-main-text));
}

/* Chairs and Other Members: one labelled avatar row each. */
.ph-header__group + .ph-header__group {
  margin-top: var(--ph-space-3, 12px);
}

.ph-header__group-title {
  margin: 0 0 var(--ph-space-2, 8px);
  font-size: var(--ph-text-sm, 14px);
  font-weight: 700;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-header__row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ph-space-4, 16px);
  justify-content: space-between;
  align-items: flex-start;
  margin-top: var(--ph-space-4, 16px);
}

.ph-header__text {
  min-width: 0;
  flex: 1 1 320px;
}

.ph-header__title {
  margin: 0;
  padding: 0;
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-2xl, 28px);
  font-weight: 700;
  line-height: 1.25;
}

.ph-header__emoji {
  margin-inline-end: var(--ph-space-2, 8px);
}

.ph-header__desc {
  margin: var(--ph-space-1, 4px) 0 0;
  font-size: var(--ph-text-md, 15px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}


.ph-btn {
  box-sizing: border-box;
  min-height: 40px;
  padding: 0 var(--ph-space-4, 16px);
  display: inline-flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  font: inherit;
  font-size: var(--ph-text-sm, 14px);
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease;
}

.ph-btn__icon {
  width: 18px;
  height: 18px;
  flex: 0 0 18px;
}


.ph-btn:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

/* "Change My Status to …": a purple outline pill, first in the top row, Notifications to its right. */
.ph-header__empty {
  margin: 0;
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-participate {
  border-color: var(--ph-color-primary, var(--color-primary-element));
  color: var(--ph-color-link, var(--color-primary-element-text-dark));
}

.ph-participate:hover:not(:disabled) {
  background: var(--ph-color-primary-soft, var(--color-primary-element-light));
}

.ph-btn:disabled {
  cursor: default;
  opacity: 0.7;
}

.ph-participate:disabled {
  border-color: var(--ph-color-border, var(--color-border));
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  opacity: 1;
}

.ph-link-btn {
  min-height: 40px;
  padding: 0 var(--ph-space-1, 4px);
  border: 0;
  background: none;
  font: inherit;
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}

.ph-link-btn:hover:not(:disabled) {
  color: var(--ph-color-text, var(--color-main-text));
}

.ph-link-btn:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-header__confirm {
  margin-top: var(--ph-space-2, 8px);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
}

.ph-header__confirm-text,
.ph-header__note {
  margin: 0;
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-header__note {
  margin-top: var(--ph-space-2, 8px);
}

.ph-pin-error {
  margin: var(--ph-space-2, 8px) 0 0;
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-error, var(--color-error));
}

/* Mobile: full-width action row, 44px tap targets. */
@media (max-width: 599px) {

  /* auto, not 0: with a zero basis the label wraps instead of the row. */
  .ph-btn {
    flex: 1 1 auto;
    justify-content: center;
    min-height: 44px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ph-btn {
    transition: none;
  }
}
</style>
