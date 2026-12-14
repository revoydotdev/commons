<script setup>
import { computed } from 'vue'
import PreviewShell from './PreviewShell.vue'
import { relativeTime } from '../../lib/format.js'

const props = defineProps({
  status: { type: String, default: 'ready' },
  data: { type: Object, default: null },
  href: { type: String, default: '' },
  locale: { type: String, default: undefined },
  now: { type: Number, default: () => Date.now() },
})

// Older backends send unread as a boolean; Number(true) is 1 and Number(false) is 0.
const unread = computed(() => Math.max(0, Number(props.data?.unread) || 0))
const lastAt = computed(() => props.data?.lastAt ?? null)
const lastActor = computed(() => props.data?.lastActor || '')
const lastSnippet = computed(() => props.data?.lastSnippet || '')
const linked = computed(() => !!props.href)
const isEmpty = computed(() => !linked.value || (lastAt.value === null && !lastSnippet.value))
const when = computed(() => relativeTime(lastAt.value, props.now, props.locale))
const unreadText = computed(() => `${unread.value} unread ${unread.value === 1 ? 'message' : 'messages'}`)
</script>

<template>
  <PreviewShell
    :status="linked ? status : 'ready'"
    :valid="!linked || (data != null && typeof data === 'object')"
    :empty="isEmpty"
    :empty-text="linked ? 'No messages yet' : 'No chat room linked'"
  >
    <div class="ph-chat">
      <span
        v-if="unread > 0"
        class="ph-chat__badge"
        role="img"
        :aria-label="unreadText"
      >{{ unread }}</span>
      <div class="ph-chat__main">
        <p v-if="lastSnippet" class="ph-chat__line">
          <span v-if="lastActor" class="ph-chat__actor">{{ lastActor }}: </span>{{ lastSnippet }}
        </p>
        <p v-else class="ph-chat__line">
          {{ unread > 0 ? unreadText : 'You are all caught up' }}
        </p>
        <span v-if="when" class="ph-row__meta">{{ when }}</span>
      </div>
    </div>
  </PreviewShell>
</template>

<style scoped>
.ph-chat {
  display: flex;
  align-items: flex-start;
  gap: var(--ph-space-3, 12px);
}

.ph-chat__badge {
  flex: none;
  min-width: 28px;
  height: 28px;
  padding: 0 var(--ph-space-2, 8px);
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-primary, var(--color-primary-element));
  color: var(--ph-color-primary-contrast, var(--color-primary-element-text));
  font-weight: 700;
  line-height: 28px;
  text-align: center;
}

.ph-chat__main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ph-chat__line {
  margin: 0;
  color: var(--ph-color-text, var(--color-main-text));
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.ph-chat__actor {
  font-weight: 600;
}

.ph-chat :deep(.ph-row__meta) {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-xs, 12px);
}
</style>
