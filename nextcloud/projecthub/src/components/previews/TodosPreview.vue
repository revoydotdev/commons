<script setup>
import { computed } from 'vue'
import PreviewShell from './PreviewShell.vue'
import { formatDue } from '../../lib/format.js'

const props = defineProps({
  status: { type: String, default: 'ready' },
  data: { type: Object, default: null },
  href: { type: String, default: '' },
  locale: { type: String, default: undefined },
  now: { type: Number, default: () => Date.now() },
})

const open = computed(() => Number(props.data?.open) || 0)
const overdue = computed(() => Number(props.data?.overdue) || 0)
const next = computed(() => (Array.isArray(props.data?.next) ? props.data.next.slice(0, 3) : []))

function dueInfo(iso) {
  const text = formatDue(iso, props.now, props.locale)
  let tone = ''
  if (text.startsWith('Overdue')) tone = 'overdue'
  else if (text === 'Today') tone = 'today'
  return { text, tone }
}
</script>

<template>
  <PreviewShell
    :status="status"
    :valid="data != null && typeof data.open === 'number'"
    :empty="open === 0"
    empty-text="Nothing to do. Enjoy it."
  >
    <p class="ph-todos__summary">
      <span>{{ open }} open</span>
      <span v-if="overdue > 0" class="ph-chip ph-chip--error ph-todos__overdue">{{ overdue }} overdue</span>
    </p>
    <ul class="ph-rows">
      <li v-for="(t, i) in next" :key="t.id ?? i" class="ph-row">
        <div class="ph-row__main">
          <a v-if="t.url" class="ph-row__link" :href="t.url">{{ t.title || 'Untitled' }}</a>
          <span v-else class="ph-row__link">{{ t.title || 'Untitled' }}</span>
        </div>
        <span
          v-if="t.due && dueInfo(t.due).text"
          class="ph-chip"
          :class="dueInfo(t.due).tone ? `ph-chip--${dueInfo(t.due).tone}` : ''"
        >{{ dueInfo(t.due).text }}</span>
      </li>
    </ul>
  </PreviewShell>
</template>

<style scoped>
.ph-todos__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  margin: 0 0 var(--ph-space-1, 4px);
  color: var(--ph-color-text, var(--color-main-text));
  font-weight: 600;
}

.ph-todos__overdue {
  line-height: 20px;
}
</style>
