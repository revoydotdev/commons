<script setup>
// Edit one card: title, description, due date, assignees, move to another column,
// done, delete. The form edits a copy; Save sends one patch. Delete asks once more
// in place before it fires.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useFocusTrap } from '../lib/useFocusTrap.js'

const props = defineProps({
  card: { type: Object, required: true },
  columns: { type: Array, required: true },
  users: { type: Array, default: () => [] },
  canEdit: { type: Boolean, default: false },
  // The parent is writing the card. The editor stays open meanwhile (and after a failure,
  // with `error` saying what went wrong) so nothing the person typed is lost.
  busy: { type: Boolean, default: false },
  error: { type: String, default: '' },
})
const emit = defineEmits(['save', 'delete', 'close'])

const title = ref(props.card.title)
const description = ref(props.card.description || '')
const due = ref(props.card.duedate ? props.card.duedate.slice(0, 10) : '')
const stackId = ref(props.card.stackId)
const done = ref(!!props.card.done)
const assigned = ref((props.card.assignedUsers || []).map((a) => a.participant?.uid).filter(Boolean))
const heading = ref(null)
const confirmingDelete = ref(false)
const colTitle = computed(() => props.columns.find((c) => c.id === props.card.stackId)?.title || '')

const root = ref(null)
let downOnScrim = false

// Tab wrap and Escape live in useFocusTrap, which hears Escape on <body> too: a click on
// dead space inside the dialog moves focus there, and the editor could otherwise only be
// left with the mouse. Escape does nothing mid-save.
// Focus goes back to the card that opened the editor (or its replacement after a reload).
function restoreFocus(opener) {
  const id = opener?.getAttribute?.('data-card-id') || props.card.id
  setTimeout(() => {
    const target = opener?.isConnected ? opener : document.querySelector(`[data-card-id="${id}"]`)
    target?.focus?.()
  }, 30)
}
useFocusTrap(root, {
  onEscape: () => { if (!props.busy) emit('close') },
  initialFocus: heading,
  restoreFocus,
})
// Only a press that both starts and ends on the scrim dismisses; a text selection dragged
// out of the textarea ends on the scrim and must not throw the edit away.
function scrimDown(e) { downOnScrim = e.target === e.currentTarget }
function scrimClick(e) {
  if (downOnScrim && e.target === e.currentTarget) emit('close')
  downOnScrim = false
}
const onNavigate = () => emit('close')

onMounted(() => {
  window.addEventListener('popstate', onNavigate)
  window.addEventListener('hashchange', onNavigate)
})
onBeforeUnmount(() => {
  window.removeEventListener('popstate', onNavigate)
  window.removeEventListener('hashchange', onNavigate)
})

function save() {
  if (props.busy) return
  emit('save', {
    title: title.value.trim() || props.card.title,
    description: description.value,
    duedate: due.value ? new Date(`${due.value}T12:00:00`).toISOString() : null,
    stackId: stackId.value,
    done: done.value,
    assigned: assigned.value,
  })
}
</script>

<template>
  <div ref="root" class="ph-kdlg__scrim" @mousedown="scrimDown" @click="scrimClick">
    <form class="ph-kdlg" role="dialog" aria-modal="true" aria-labelledby="ph-kdlg-title" :aria-busy="busy ? 'true' : 'false'" @submit.prevent="save">
      <h3 id="ph-kdlg-title" ref="heading" class="ph-kdlg__title" tabindex="-1">Card in {{ colTitle }}</h3>
      <label for="ph-kdlg-name">Title</label>
      <input id="ph-kdlg-name" v-model="title" :disabled="!canEdit" maxlength="255" />
      <label for="ph-kdlg-desc">Description</label>
      <textarea id="ph-kdlg-desc" v-model="description" rows="5" :disabled="!canEdit" />
      <label for="ph-kdlg-due">Due date</label>
      <input id="ph-kdlg-due" v-model="due" type="date" :disabled="!canEdit" />
      <label for="ph-kdlg-col">Column</label>
      <select id="ph-kdlg-col" v-model="stackId" :disabled="!canEdit">
        <option v-for="c in columns" :key="c.id" :value="c.id">{{ c.title }}</option>
      </select>
      <fieldset v-if="users.length" class="ph-kdlg__people" :disabled="!canEdit">
        <legend>Assigned to</legend>
        <label v-for="u in users" :key="u.uid" class="ph-kdlg__check">
          <input v-model="assigned" type="checkbox" :value="u.uid" /> {{ u.displayname || u.uid }}
        </label>
      </fieldset>
      <label class="ph-kdlg__check"><input v-model="done" type="checkbox" :disabled="!canEdit" /> Done</label>
      <p v-if="error" class="ph-kdlg__error" role="alert">{{ error }}</p>
      <div class="ph-kdlg__actions">
        <button v-if="canEdit" type="submit" class="ph-kdlg__btn ph-kdlg__btn--primary" :disabled="busy">{{ busy ? 'Saving…' : 'Save' }}</button>
        <button type="button" class="ph-kdlg__btn" :disabled="busy" @click="emit('close')">{{ canEdit ? 'Cancel' : 'Close' }}</button>
        <button
          v-if="canEdit"
          type="button"
          class="ph-kdlg__btn ph-kdlg__btn--danger"
          :disabled="busy"
          @click="confirmingDelete ? emit('delete', card) : (confirmingDelete = true)"
          @blur="confirmingDelete = false"
        >{{ confirmingDelete ? 'Click again to delete' : 'Delete' }}</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.ph-kdlg__scrim {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--ph-space-4, 16px);
  background: rgba(0, 0, 0, 0.5);
}

.ph-kdlg {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  width: min(520px, 100%);
  max-height: 90vh;
  overflow-y: auto;
  padding: var(--ph-space-5, 20px);
  border-radius: var(--ph-radius-lg, 12px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  box-sizing: border-box;
}

.ph-kdlg__title {
  margin: 0;
  font-family: var(--ph-font-display, var(--font-face));
}

.ph-kdlg input:not([type='checkbox']),
.ph-kdlg textarea,
.ph-kdlg select {
  width: 100%;
  box-sizing: border-box;
  padding: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border-dark));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface, var(--color-main-background));
  color: inherit;
  font: inherit;
}

.ph-kdlg label:not(.ph-kdlg__check) {
  font-weight: 700;
}

.ph-kdlg__people {
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 8px);
}

.ph-kdlg__check {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  min-height: 32px;
}

.ph-kdlg__error {
  margin: 0;
  color: var(--ph-color-error, var(--color-error));
}

.ph-kdlg__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ph-space-2, 8px);
  margin-top: var(--ph-space-2, 8px);
}

.ph-kdlg__btn {
  min-height: 36px;
  padding: 0 var(--ph-space-4, 16px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-pill, 999px);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.ph-kdlg__btn--primary {
  border-color: transparent;
  background: var(--ph-color-primary, var(--color-primary-element));
  color: var(--ph-color-primary-contrast, var(--color-primary-element-text));
  font-weight: 600;
}

.ph-kdlg__btn--danger {
  margin-left: auto;
  color: var(--ph-color-error, var(--color-error));
}

.ph-kdlg input:focus-visible,
.ph-kdlg textarea:focus-visible,
.ph-kdlg select:focus-visible,
.ph-kdlg__btn:focus-visible,
.ph-kdlg__title:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}
</style>
