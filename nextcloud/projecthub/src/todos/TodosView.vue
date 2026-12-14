<script setup>
// To-dos: a kanban over the project's Deck board only. Reads and writes go to
// Deck's REST API as the signed-in user, so Deck's ACL decides everything. The
// ACL also decides column controls: Deck allows stack changes only with MANAGE.
import { computed, onMounted, ref } from 'vue'
import { useFocusTrap } from '../lib/useFocusTrap.js'
import { loadState } from '@nextcloud/initial-state'
import { fetchHill, fetchTodosRef, fetchWidget } from '../api.js'
import { postCardToChat } from '../lib/crosslinks.js'
import * as hub from '../api.js'
import HillChart from '../components/hill/HillChart.vue'
import * as deck from './deckApi.js'
import { deletePlan, findCard, keyboardTarget, nextColumnOrder, normalize, planCardMove, planColumnMove } from './model.js'
import CardDialog from './CardDialog.vue'
import KanbanColumn from './KanbanColumn.vue'

const props = defineProps({
  projectId: { type: Number, required: true },
  // Optional: lets the hill's "Discuss in chat" post to the project's room (set by the Home route).
  rest: { type: String, default: '' },
})
const chatToken = ref('')
const talkUrl = (() => {
  try {
    const t = loadState('projecthub', 'project')?.links?.talk || ''
    return t && !/\/call\/?$/.test(String(t).split(/[?#]/)[0]) ? t : ''
  } catch (_) { return '' }
})()
const discussError = ref('')
// One post per click-through: a second click while the first is in flight would put the
// card in the chat twice. On success the page navigates away, so the flag stays set.
let discussing = false
function discuss(card) {
  if (discussing) return
  discussing = true
  discussError.value = ''
  postCardToChat(chatToken.value, card.url)
    .then(() => { window.location.href = talkUrl })
    .catch(() => {
      discussing = false
      discussError.value = 'Could not post to the chat.'
    })
}

const status = ref('loading') // loading | ready | error | noboard
const boardId = ref(null)
const boardUrl = ref('')
const board = ref(null)
const columns = ref([])
const hill = ref(null)
const message = ref('')
const error = ref('')
const openCard = ref(null)
const deleting = ref(null)
const deleteMode = ref('move')
const deleteTarget = ref(null)
const addingColumn = ref(false)
const newColumn = ref('')
const addInput = ref(null)
const confirmRoot = ref(null)
const cancelBtn = ref(null)

const perms = computed(() => board.value?.permissions || {})
const canEdit = computed(() => perms.value.PERMISSION_EDIT === true)
// Column edits go through the hub's scoped endpoints, so every project member gets them.
const canManage = computed(() => canEdit.value)

function say(text) {
  message.value = ''
  setTimeout(() => { message.value = text }, 20)
}

async function loadHill() {
  try {
    hill.value = await fetchHill(props.projectId)
  } catch (e) {
    hill.value = null
  }
}

async function loadColumns() {
  columns.value = normalize(await deck.getStacks(boardId.value))
}

async function load() {
  status.value = 'loading'
  try {
    const ref_ = await fetchTodosRef(props.projectId)
    if (!ref_.boardId) {
      status.value = 'noboard'
      return
    }
    boardId.value = ref_.boardId
    boardUrl.value = ref_.boardUrl
    const [b] = await Promise.all([deck.getBoard(ref_.boardId), loadColumns(), loadHill()])
    board.value = b
    status.value = 'ready'
  } catch (e) {
    status.value = 'error'
  }
}
onMounted(() => {
  load()
  fetchWidget(props.projectId, 'chat').then((d) => { chatToken.value = d?.token || '' }).catch(() => {})
})

/** Run a write; on failure show why and re-sync from Deck instead of trusting the optimistic state. */
async function run(label, fn, { reloadHill = false } = {}) {
  error.value = ''
  try {
    await fn()
  } catch (e) {
    const code = e?.response?.status
    error.value = code === 403
      ? 'You do not have permission to do that on this board.'
      : `Could not ${label}. The board was reloaded.`
    try { await loadColumns() } catch (_) { /* keep the error */ }
    return false
  }
  if (reloadHill) loadHill()
  return true
}

// ---- cards -----------------------------------------------------------------

function applyMove(plan, card) {
  columns.value = plan.columns
  return run('move the card', () => deck.moveCard(boardId.value, card, plan.stackId, plan.order), { reloadHill: true })
    .then((ok) => { if (ok) card.stackId = plan.stackId })
}

function moveTo(card, stackId, index) {
  const plan = planCardMove(columns.value, card.id, stackId, index)
  if (!plan) return Promise.resolve()
  const col = plan.columns.find((c) => c.id === stackId)
  say(`Moved ${card.title} to ${col.title}, position ${plan.order + 1} of ${col.cards.length}`)
  return applyMove(plan, { ...card })
}

function keyMove(card, dir) {
  const t = keyboardTarget(columns.value, card.id, dir)
  if (t) moveTo(card, t.stackId, t.index).then(() => focusCard(card.id))
}

function focusCard(id) {
  setTimeout(() => document.querySelector(`[data-card-id="${id}"]`)?.focus(), 30)
}

async function addCard(column, title) {
  const order = column.cards.length
  const ok = await run('add the card', async () => {
    await deck.createCard(boardId.value, column.id, { title, order })
    await loadColumns()
  }, { reloadHill: true })
  if (ok) say(`Added ${title} to ${column.title}`)
}

// Cards whose done PUT is still pending. A double-click would otherwise send done:null right
// behind done:<date>, and the two writes race.
const toggling = new Set()
async function toggleDone(card) {
  const at = findCard(columns.value, card.id)
  if (!at || toggling.has(card.id)) return
  toggling.add(card.id)
  try {
    const doneAt = card.done ? null : new Date().toISOString()
    at.card.done = doneAt
    await run('update the card', () => deck.updateCard(boardId.value, at.card, { done: doneAt }))
  } finally {
    toggling.delete(card.id)
  }
}

const saving = ref(false)
const saveError = ref('')

// The editor stays open while the writes run, and after a failure, so what the person typed
// is not lost. Steps run in order and the message names the one that failed and what
// already saved. The board is reloaded either way, and the open card is swapped for its
// fresh copy so a retry diffs assignees and column against what Deck now holds (CardDialog
// keeps its own edits when the card prop changes).
async function saveCard(patch) {
  if (saving.value) return
  const card = openCard.value
  saving.value = true
  saveError.value = ''
  error.value = ''
  const saved = []
  let failed = 'save the card'
  const target = columns.value.find((c) => c.id === patch.stackId)
  try {
    failed = 'save the title and details'
    await deck.updateCard(boardId.value, card, {
      title: patch.title,
      description: patch.description,
      duedate: patch.duedate,
      done: patch.done ? (card.done || new Date().toISOString()) : null,
    })
    saved.push('the title and details')
    const before = (card.assignedUsers || []).map((a) => a.participant?.uid)
    const add = patch.assigned.filter((u) => !before.includes(u))
    const drop = before.filter((u) => !patch.assigned.includes(u))
    if (add.length || drop.length) {
      failed = 'change who is assigned'
      for (const uid of add) await deck.assignUser(boardId.value, card, uid)
      for (const uid of drop) await deck.unassignUser(boardId.value, card, uid)
      saved.push('who is assigned')
    }
    if (patch.stackId !== card.stackId) {
      failed = `move it to ${target?.title || 'that column'}`
      await deck.moveCard(boardId.value, card, patch.stackId, target ? target.cards.length : 0)
    }
  } catch (e) {
    const msg = e?.response?.status === 403
      ? 'You do not have permission to do that on this board.'
      : `${saved.length ? `Saved ${saved.join(' and ')}, but could not` : 'Could not'} ${failed}. Try again.`
    try {
      await loadColumns()
      const fresh = findCard(columns.value, card.id)
      if (fresh && openCard.value === card) openCard.value = fresh.card
    } catch (_) { /* keep the message */ }
    if (openCard.value) saveError.value = msg
    else error.value = msg
    saving.value = false
    return
  }
  try {
    await loadColumns()
  } catch (_) {
    error.value = 'Saved, but could not refresh the board. Reload the page.'
  }
  saving.value = false
  if (openCard.value === card) openCard.value = null
  loadHill()
  say(`Saved ${patch.title}`)
}

function closeCard() {
  if (saving.value) return
  openCard.value = null
  saveError.value = ''
}

async function remove(card) {
  openCard.value = null
  const ok = await run('delete the card', async () => {
    await deck.deleteCard(boardId.value, card)
    await loadColumns()
  }, { reloadHill: true })
  if (ok) say(`Deleted ${card.title}`)
}

// ---- drag and drop ---------------------------------------------------------

function dragCard(e, card) {
  e.dataTransfer.setData('application/x-ph-card', String(card.id))
  e.dataTransfer.effectAllowed = 'move'
}

function dropCard(e, column, index) {
  const id = Number(e.dataTransfer?.getData('application/x-ph-card'))
  const at = id ? findCard(columns.value, id) : null
  if (at) moveTo(at.card, column.id, index)
}

function dragColumn(e, column) {
  e.dataTransfer.setData('application/x-ph-column', String(column.id))
  e.dataTransfer.effectAllowed = 'move'
}

function dropColumn(e, column) {
  const id = Number(e.dataTransfer?.getData('application/x-ph-column'))
  if (id && id !== column.id) moveColumn({ id }, columns.value.findIndex((c) => c.id === column.id))
}

// ---- columns (need MANAGE) -------------------------------------------------

const HILL_TITLES = ['uphill', 'crest', 'downhill']
const hillWarning = ref('')

async function renameColumn(column, title) {
  const old = column.title
  const isHill = (t) => HILL_TITLES.includes(String(t).trim().toLowerCase())
  hillWarning.value = isHill(old) && !isHill(title)
    ? `Renaming "${old}" turns off the hill chart: it reads the Uphill, Crest and Downhill column names. Rename it back to turn it on again.`
    : ''
  const target = columns.value.find((c) => c.id === column.id)
  target.title = title
  const ok = await run('rename the column', async () => {
    await hub.renameColumn(props.projectId, column.id, title)
    await loadColumns()
  }, { reloadHill: true })
  if (ok) say(`Renamed ${old} to ${title}`)
}

async function moveColumn(column, toIndex) {
  const changes = planColumnMove(columns.value, column.id, toIndex)
  if (!changes.length) return
  const ok = await run('reorder the columns', async () => {
    const at = columns.value.findIndex((c) => c.id === column.id)
    const to = Math.max(0, Math.min(toIndex, columns.value.length - 1))
    if (at === to) return
    await hub.reorderColumn(props.projectId, column.id, to)
    await loadColumns()
  })
  if (ok) say('Columns reordered')
}

async function startAddColumn() {
  addingColumn.value = true
  setTimeout(() => addInput.value?.focus(), 20)
}

async function commitAddColumn() {
  const t = newColumn.value.trim()
  newColumn.value = ''
  addingColumn.value = false
  if (!t) return
  const ok = await run('add the column', async () => {
    await hub.createColumn(props.projectId, t)
    await loadColumns()
  }, { reloadHill: true })
  if (ok) say(`Added column ${t}`)
}

// The confirm is a modal: Tab stays inside it, Escape closes it, and focus starts on Cancel,
// the safe choice for a destructive question. The menu item that opened it is gone by then,
// so focus goes back to that column's options button instead.
let deletingColumnId = null
useFocusTrap(confirmRoot, {
  onEscape: () => { deleting.value = null },
  initialFocus: cancelBtn,
  restoreFocus: () => {
    const id = deletingColumnId
    setTimeout(() => document.querySelector(`[data-column-menu="${id}"]`)?.focus?.(), 0)
  },
})

function askDelete(column) {
  deletingColumnId = column.id
  deleting.value = column
  deleteMode.value = column.cards.length ? 'move' : 'archive'
  deleteTarget.value = columns.value.find((c) => c.id !== column.id)?.id ?? null
}

async function confirmDelete() {
  const column = deleting.value
  deleting.value = null
  let plan
  try {
    plan = deletePlan(columns.value, column.id, deleteMode.value, deleteTarget.value)
  } catch (e) {
    error.value = 'Choose a column to move the cards to, or archive them.'
    return
  }
  const ok = await run('delete the column', async () => {
    await hub.deleteColumn(props.projectId, column.id, deleteMode.value, deleteMode.value === 'move' ? deleteTarget.value : null)
    await loadColumns()
  }, { reloadHill: true })
  if (ok) say(`Deleted column ${column.title}`)
}

const otherColumns = computed(() => columns.value.filter((c) => c.id !== deleting.value?.id))
</script>

<template>
  <div class="ph-todos">
    <h2 class="ph-todos__title">To-Dos</h2>
    <p class="ph-todos__sr" role="status" aria-live="polite">{{ message }}</p>
    <p v-if="status === 'loading'" class="ph-todos__muted">Loading the board…</p>
    <p v-else-if="status === 'error'" class="ph-todos__muted" role="alert">
      Couldn't load the board. <button type="button" class="ph-todos__link" @click="load">Try again</button>
    </p>
    <p v-else-if="status === 'noboard'" class="ph-todos__muted">This project has no board yet.</p>
    <template v-else>
      <section v-if="hill && hill.available" class="ph-todos__hill" aria-labelledby="ph-todos-hill">
        <h3 id="ph-todos-hill" class="ph-todos__sub">Hill Chart</h3>
        <HillChart :data="hill" :can-chat="!!chatToken && !!talkUrl" @discuss="discuss" />
        <p v-if="discussError" class="ph-todos__error" role="alert">{{ discussError }}</p>
      </section>

      <p v-if="error" class="ph-todos__error" role="alert">{{ error }}</p>
      <p v-if="hillWarning" class="ph-todos__muted ph-todos__warn" role="status">{{ hillWarning }}</p>
      <p v-if="!canEdit" class="ph-todos__muted">You can view this board but not change it.</p>

      <div class="ph-todos__board" role="group" aria-label="Board columns">
        <KanbanColumn
          v-for="(col, i) in columns"
          :key="col.id"
          :column="col"
          :index="i"
          :count="columns.length"
          :can-edit="canEdit"
          :can-manage="canManage"
          @rename="renameColumn"
          @delete="askDelete"
          @move-column="moveColumn"
          @add-card="addCard"
          @open-card="openCard = $event; saveError = ''"
          @toggle-done="toggleDone"
          @key-move="keyMove"
          @drag-card="dragCard"
          @drop-card="dropCard"
          @drag-column="dragColumn"
          @drop-column="dropColumn"
        />
        <div v-if="canManage" class="ph-todos__addcol">
          <input
            v-if="addingColumn"
            ref="addInput"
            v-model="newColumn"
            class="ph-todos__input"
            maxlength="100"
            placeholder="Column name"
            aria-label="New column name"
            @blur="commitAddColumn"
            @keydown.enter.prevent="commitAddColumn"
            @keydown.esc.prevent="newColumn = ''; addingColumn = false"
          />
          <button v-else type="button" class="ph-todos__btn" @click="startAddColumn">+ Add column</button>
        </div>
      </div>
    </template>

    <CardDialog
      v-if="openCard"
      :card="openCard"
      :columns="columns"
      :users="board?.users || []"
      :can-edit="canEdit"
      :busy="saving"
      :error="saveError"
      @save="saveCard"
      @delete="remove"
      @close="closeCard"
    />

    <div v-if="deleting" ref="confirmRoot" class="ph-todos__scrim" @click.self="deleting = null">
      <div class="ph-todos__confirm" role="alertdialog" aria-modal="true" aria-labelledby="ph-del-title">
        <h3 id="ph-del-title">Delete "{{ deleting.title }}"?</h3>
        <template v-if="deleting.cards.length">
          <p>This column has {{ deleting.cards.length }} {{ deleting.cards.length === 1 ? 'card' : 'cards' }}. What should happen to them?</p>
          <label class="ph-todos__radio"><input v-model="deleteMode" type="radio" value="move" :disabled="!otherColumns.length" /> Move them to</label>
          <select v-model="deleteTarget" class="ph-todos__input" :disabled="deleteMode !== 'move'" aria-label="Move cards to column">
            <option v-for="c in otherColumns" :key="c.id" :value="c.id">{{ c.title }}</option>
          </select>
          <label class="ph-todos__radio"><input v-model="deleteMode" type="radio" value="archive" /> Archive them</label>
        </template>
        <p v-else>The column is empty.</p>
        <div class="ph-todos__actions">
          <button type="button" class="ph-todos__btn ph-todos__btn--danger" @click="confirmDelete">Delete column</button>
          <button ref="cancelBtn" type="button" class="ph-todos__btn" @click="deleting = null">Cancel</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ph-todos {
  box-sizing: border-box;
  /* Full width: the board grows with the viewport (see Shell.vue). */
  width: 100%;
  margin: 0 auto;
  padding: var(--ph-space-4, 16px);
  color: var(--ph-color-text, var(--color-main-text));
  font-family: var(--ph-font-body, var(--font-face));
}

.ph-todos__title {
  margin: 0 0 var(--ph-space-3, 12px);
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-xl, 22px);
}

.ph-todos__sub {
  margin: 0 0 var(--ph-space-2, 8px);
  font-size: var(--ph-text-md, 16px);
}

.ph-todos__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.ph-todos__muted {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-todos__warn {
  color: var(--ph-color-warning, #8a5a00);
}

.ph-todos__error {
  color: var(--ph-color-error, var(--color-error));
}

.ph-todos__hill {
  /* The hill chart is read, not scanned across; keep it at reading width. */
  max-width: 1200px;
  box-sizing: border-box;
  margin-bottom: var(--ph-space-5, 20px);
  padding: var(--ph-space-4, 16px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-lg, 12px);
  background: var(--ph-color-surface, var(--color-main-background));
}

.ph-todos__board {
  display: flex;
  align-items: flex-start;
  gap: var(--ph-space-3, 12px);
  padding-bottom: var(--ph-space-3, 12px);
  overflow-x: auto;
}

.ph-todos__addcol {
  flex: 0 0 240px;
}

.ph-todos__btn,
.ph-todos__link {
  min-height: 36px;
  padding: 0 var(--ph-space-4, 16px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-pill, 999px);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.ph-todos__link {
  min-height: 0;
  padding: 0;
  border: 0;
  color: var(--ph-color-link, var(--color-primary-element));
  text-decoration: underline;
}

.ph-todos__btn--danger {
  border-color: transparent;
  background: var(--ph-color-error, var(--color-error));
  color: #fff;
}

.ph-todos__input {
  width: 100%;
  box-sizing: border-box;
  padding: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border-dark));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface, var(--color-main-background));
  color: inherit;
  font: inherit;
}

.ph-todos__scrim {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--ph-space-4, 16px);
  background: rgba(0, 0, 0, 0.5);
}

.ph-todos__confirm {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  width: min(420px, 100%);
  padding: var(--ph-space-5, 20px);
  border-radius: var(--ph-radius-lg, 12px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  box-sizing: border-box;
}

.ph-todos__confirm h3,
.ph-todos__confirm p {
  margin: 0;
}

.ph-todos__radio {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
}

.ph-todos__actions {
  display: flex;
  gap: var(--ph-space-2, 8px);
  margin-top: var(--ph-space-2, 8px);
}

.ph-todos__btn:focus-visible,
.ph-todos__link:focus-visible,
.ph-todos__input:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}

@media (max-width: 480px) {
  .ph-todos__board {
    scroll-snap-type: x proximity;
  }
}
</style>
