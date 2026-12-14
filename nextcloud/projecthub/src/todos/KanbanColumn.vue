<script setup>
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import KanbanCard from './KanbanCard.vue'

const props = defineProps({
  column: { type: Object, required: true },
  index: { type: Number, required: true },
  count: { type: Number, required: true },
  canEdit: { type: Boolean, default: false },
  canManage: { type: Boolean, default: false },
})
const emit = defineEmits([
  'rename', 'delete', 'move-column', 'add-card', 'open-card', 'toggle-done', 'key-move',
  'drop-card', 'drag-card', 'drag-column', 'drop-column',
])

const renaming = ref(false)
const draft = ref('')
const input = ref(null)
const adding = ref(false)
const newTitle = ref('')
const addInput = ref(null)
const menuOpen = ref(false)
const menuBtn = ref(null)
const menuList = ref(null)
const menuStyle = ref({})

// The board scrolls horizontally, which forces overflow-y to clip too, so an absolutely
// positioned list was cut off at the bottom of a short column. Position it fixed against
// the viewport instead, flipping above the button when there is no room below.
function placeMenu() {
  const b = menuBtn.value?.getBoundingClientRect()
  if (!b) return
  const w = 176
  const h = menuList.value?.offsetHeight || 190
  const left = Math.max(8, Math.min(b.right - w, window.innerWidth - w - 8))
  const below = b.bottom + 4
  const top = below + h > window.innerHeight - 8 ? Math.max(8, b.top - 4 - h) : below
  menuStyle.value = { left: `${left}px`, top: `${top}px`, minWidth: `${w}px` }
}
function closeMenu() { menuOpen.value = false }
function onDocPointer(e) {
  if (!menuBtn.value?.contains(e.target) && !menuList.value?.contains(e.target)) closeMenu()
}
function onDocKey(e) {
  if (e.key === 'Escape') { closeMenu(); menuBtn.value?.focus() }
}
function toggleMenu() { menuOpen.value = !menuOpen.value }
function detach() {
  document.removeEventListener('pointerdown', onDocPointer, true)
  document.removeEventListener('keydown', onDocKey, true)
  window.removeEventListener('resize', closeMenu)
  window.removeEventListener('scroll', closeMenu, true)
}
watch(menuOpen, async (open) => {
  detach()
  if (!open) return
  // Attach before awaiting: a menu that closes, or a column that unmounts, during the tick
  // is then cleaned up by detach() (which the closing watch run and onBeforeUnmount call)
  // instead of leaving listeners nobody removes.
  document.addEventListener('pointerdown', onDocPointer, true)
  document.addEventListener('keydown', onDocKey, true)
  window.addEventListener('resize', closeMenu)
  window.addEventListener('scroll', closeMenu, true)
  placeMenu()
  await nextTick()
  if (menuOpen.value) placeMenu()
})
onBeforeUnmount(detach)
const over = ref(false)

async function startRename() {
  menuOpen.value = false
  draft.value = props.column.title
  renaming.value = true
  await nextTick()
  input.value?.select()
}
function commitRename() {
  if (!renaming.value) return
  renaming.value = false
  const t = draft.value.trim()
  if (t && t !== props.column.title) emit('rename', props.column, t)
}

async function startAdd() {
  adding.value = true
  await nextTick()
  addInput.value?.focus()
}
function commitAdd() {
  const t = newTitle.value.trim()
  if (t) emit('add-card', props.column, t)
  newTitle.value = ''
  adding.value = false
}

function dropOnCard(e, i) {
  over.value = false
  e.stopPropagation()
  emit('drop-card', e, props.column, i)
}
function onDragOver(e) {
  e.preventDefault()
  over.value = true
}
function onDrop(e) {
  over.value = false
  if (e.dataTransfer?.types?.includes('application/x-ph-column')) emit('drop-column', e, props.column)
  else emit('drop-card', e, props.column, props.column.cards.length)
}
</script>

<template>
  <section
    class="ph-kcol"
    :class="{ 'ph-kcol--over': over }"
    :aria-label="`${column.title}, ${column.cards.length} cards`"
    @dragover="onDragOver"
    @dragleave="over = false"
    @drop.prevent="onDrop"
  >
    <header
      class="ph-kcol__head"
      :draggable="canManage && !renaming"
      @dragstart="canManage && emit('drag-column', $event, column)"
    >
      <input
        v-if="renaming"
        ref="input"
        v-model="draft"
        class="ph-kcol__rename"
        maxlength="100"
        :aria-label="`Rename column ${column.title}`"
        @blur="commitRename"
        @keydown.enter.prevent="commitRename"
        @keydown.esc.prevent="renaming = false"
      />
      <template v-else>
        <h3 class="ph-kcol__title">
          <button v-if="canManage" type="button" class="ph-kcol__titlebtn" :title="'Rename column'" @click="startRename">{{ column.title }}</button>
          <template v-else>{{ column.title }}</template>
        </h3>
        <span class="ph-kcol__count" aria-hidden="true">{{ column.cards.length }}</span>
      </template>
      <div v-if="canManage && !renaming" class="ph-kcol__menu">
        <button
          ref="menuBtn"
          :data-column-menu="column.id"
          type="button"
          class="ph-kcol__menubtn"
          aria-haspopup="true"
          :aria-expanded="menuOpen ? 'true' : 'false'"
          :aria-label="`Column options for ${column.title}`"
          @click="toggleMenu"
        >&#8943;</button>
        <ul v-if="menuOpen" ref="menuList" class="ph-kcol__list" role="menu" :style="menuStyle">
          <li role="none"><button type="button" role="menuitem" @click="startRename">Rename</button></li>
          <li role="none"><button type="button" role="menuitem" :disabled="index === 0" @click="menuOpen = false; emit('move-column', column, index - 1)">Move left</button></li>
          <li role="none"><button type="button" role="menuitem" :disabled="index === count - 1" @click="menuOpen = false; emit('move-column', column, index + 1)">Move right</button></li>
          <li role="none"><button type="button" role="menuitem" class="ph-kcol__danger" @click="menuOpen = false; emit('delete', column)">Delete column…</button></li>
        </ul>
      </div>
    </header>

    <ul class="ph-kcol__cards">
      <template v-for="(card, i) in column.cards" :key="card.id">
        <KanbanCard
          :card="card"
          :can-edit="canEdit"
          @open="emit('open-card', $event)"
          @toggle-done="emit('toggle-done', $event)"
          @key-move="(c, d) => emit('key-move', c, d)"
          @dragstart-card="(e, c) => emit('drag-card', e, c)"
          @dragover.prevent
          @drop.prevent="dropOnCard($event, i)"
        />
      </template>
    </ul>

    <div v-if="canEdit" class="ph-kcol__add">
      <input
        v-if="adding"
        ref="addInput"
        v-model="newTitle"
        class="ph-kcol__rename"
        maxlength="255"
        placeholder="Card title"
        :aria-label="`New card in ${column.title}`"
        @blur="commitAdd"
        @keydown.enter.prevent="commitAdd"
        @keydown.esc.prevent="newTitle = ''; adding = false"
      />
      <button v-else type="button" class="ph-kcol__addbtn" @click="startAdd">+ Add a card</button>
    </div>
  </section>
</template>

<style scoped>
.ph-kcol {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  /* Columns share the board width: they grow to fill a wide screen, cap at a
     readable width, and only scroll sideways once they hit the floor. */
  flex: 1 0 clamp(248px, 20vw, 320px);
  max-width: 420px;
  max-height: 70vh;
  padding: var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-lg, 12px);
  background: var(--ph-color-surface, var(--color-main-background));
  box-sizing: border-box;
}

.ph-kcol--over {
  outline: 2px dashed var(--ph-color-primary, var(--color-primary-element));
}

.ph-kcol__head {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  position: relative;
}

.ph-kcol__title {
  flex: 1;
  margin: 0;
  font-size: var(--ph-text-md, 16px);
  font-family: var(--ph-font-display, var(--font-face));
  overflow-wrap: anywhere;
}

.ph-kcol__titlebtn {
  padding: 2px 4px;
  margin: -2px -4px;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: 700;
  text-align: left;
  border-radius: var(--ph-radius-sm, 4px);
  cursor: text;
}

.ph-kcol__titlebtn:hover {
  background: var(--ph-color-primary-soft, var(--color-background-hover));
}

.ph-kcol__count {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-sm, 14px);
}

.ph-kcol__rename {
  flex: 1;
  min-width: 0;
  padding: var(--ph-space-1, 4px) var(--ph-space-2, 8px);
  border: 1px solid var(--ph-color-primary, var(--color-primary-element));
  border-radius: var(--ph-radius-sm, 4px);
  background: var(--ph-color-surface, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
}

.ph-kcol__menubtn,
.ph-kcol__addbtn {
  min-width: 36px;
  min-height: 36px;
  line-height: 1;
  border: 0;
  border-radius: var(--ph-radius-sm, 4px);
  background: none;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font: inherit;
  cursor: pointer;
}

.ph-kcol__addbtn {
  width: 100%;
  text-align: left;
  padding: 0 var(--ph-space-2, 8px);
}

.ph-kcol__menubtn:hover,
.ph-kcol__addbtn:hover {
  background: var(--ph-color-primary-soft, var(--color-background-hover));
}

.ph-kcol__menubtn:focus-visible,
.ph-kcol__addbtn:focus-visible,
.ph-kcol__titlebtn:focus-visible,
.ph-kcol__rename:focus-visible,
.ph-kcol__list button:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-kcol__menu {
  position: relative;
}

.ph-kcol__list {
  position: fixed;
  z-index: 2000;
  margin: 0;
  padding: var(--ph-space-1, 4px);
  list-style: none;
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  box-shadow: var(--ph-shadow-overlay, 0 2px 8px rgba(0, 0, 0, 0.2));
}

.ph-kcol__list button {
  width: 100%;
  min-height: 36px;
  padding: 0 var(--ph-space-3, 12px);
  border: 0;
  background: none;
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
  text-align: left;
  cursor: pointer;
}

@media (pointer: coarse) {
  .ph-kcol__menubtn,
  .ph-kcol__addbtn {
    min-width: 44px;
    min-height: 44px;
  }

  .ph-kcol__list button {
    min-height: 44px;
  }
}

.ph-kcol__list button:disabled {
  opacity: 0.4;
  cursor: default;
}

.ph-kcol__danger {
  color: var(--ph-color-error, var(--color-error)) !important;
}

.ph-kcol__cards {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  min-height: 24px;
}
</style>
