<script setup>
import { computed } from 'vue'
import { dueState } from './model.js'

const props = defineProps({
  card: { type: Object, required: true },
  canEdit: { type: Boolean, default: false },
  now: { type: Number, default: () => Date.now() },
})
const emit = defineEmits(['open', 'toggle-done', 'key-move', 'dragstart-card'])

const due = computed(() => dueState(props.card.duedate, props.now))
const dueText = computed(() => {
  if (!props.card.duedate) return ''
  return new Date(props.card.duedate).toLocaleDateString(document.documentElement.lang || undefined, { month: 'short', day: 'numeric' })
})
const isDone = computed(() => !!props.card.done)
const people = computed(() => (props.card.assignedUsers || []).map((a) => a.participant?.displayname || a.participant?.uid).filter(Boolean))

const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }
function onKey(e) {
  if (e.key === 'Enter' && e.target === e.currentTarget) {
    e.preventDefault()
    emit('open', props.card)
  } else if (props.canEdit && e.altKey && ARROWS[e.key]) {
    e.preventDefault()
    emit('key-move', props.card, ARROWS[e.key])
  }
}
</script>

<template>
  <li
    class="ph-kcard"
    :class="{ 'ph-kcard--done': isDone }"
    :draggable="canEdit"
    tabindex="0"
    :data-card-id="card.id"
    :aria-label="`${card.title}${isDone ? ', done' : ''}${dueText ? ', due ' + dueText : ''}. Press Enter to open${canEdit ? ', Alt plus arrow keys to move' : ''}`"
    @keydown="onKey"
    @dragstart="emit('dragstart-card', $event, card)"
  >
    <label v-if="canEdit" class="ph-kcard__check">
      <input type="checkbox" :checked="isDone" :aria-label="`Mark ${card.title} done`" @change="emit('toggle-done', card)" />
    </label>
    <button type="button" class="ph-kcard__title" tabindex="-1" @click="emit('open', card)">{{ card.title }}</button>
    <span v-if="dueText" class="ph-kcard__due" :class="`ph-kcard__due--${due}`">{{ due === 'overdue' ? 'Overdue ' : '' }}{{ dueText }}</span>
    <span v-if="people.length" class="ph-kcard__people">{{ people.join(', ') }}</span>
  </li>
</template>

<style scoped>
.ph-kcard {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--ph-space-1, 4px) var(--ph-space-2, 8px);
  align-items: start;
  padding: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  cursor: grab;
}

.ph-kcard:not([draggable='true']) {
  cursor: default;
}

.ph-kcard:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-kcard--done .ph-kcard__title {
  text-decoration: line-through;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-kcard__check {
  display: flex;
  min-height: 24px;
  align-items: center;
}

@media (pointer: coarse) {
  .ph-kcard__check {
    min-height: 44px;
    min-width: 44px;
    justify-content: center;
    margin: -10px 0 -10px -10px;
  }
}

.ph-kcard__title {
  grid-column: 2;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  font-weight: 600;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: pointer;
}

.ph-kcard__title:first-child {
  grid-column: 1 / -1;
}

.ph-kcard__due,
.ph-kcard__people {
  grid-column: 2;
  font-size: var(--ph-text-xs, 12px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-kcard__due--overdue {
  color: var(--ph-color-error, var(--color-error));
  font-weight: 700;
}
</style>
