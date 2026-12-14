<script setup>
// Message Board card body: latest posts with comment counts. New posts are
// written from the board itself, not from the card.
import { computed } from 'vue'
import PreviewShell from '../previews/PreviewShell.vue'
import { relativeTime } from '../../lib/format.js'

const props = defineProps({
  status: { type: String, default: 'ready' },
  data: { type: Object, default: null },
  locale: { type: String, default: undefined },
  postHref: { type: String, default: 'board' },
  now: { type: Number, default: () => Date.now() },
})

const posts = computed(() => (Array.isArray(props.data?.posts) ? props.data.posts.slice(0, 3) : []))

function when(ts) {
  return relativeTime(ts, props.now, props.locale)
}
function commentLabel(n) {
  return `${n} ${n === 1 ? 'comment' : 'comments'}`
}
</script>

<template>
  <PreviewShell
    :status="status"
    :valid="data != null && Array.isArray(data.posts)"
    :empty="posts.length === 0"
    empty-text="No posts yet"
  >
    <ul class="ph-board__rows">
      <li v-for="p in posts" :key="p.id" class="ph-board__row">
        <a class="ph-board__subject" :href="`${postHref}/${p.id}`">{{ p.subject }}</a>
        <span class="ph-board__meta">
          {{ p.author?.displayName }} · {{ when(p.ts) }}
          <span v-if="p.comments" class="ph-board__comments" :aria-label="commentLabel(p.comments)">{{ commentLabel(p.comments) }}</span>
        </span>
      </li>
    </ul>
  </PreviewShell>
</template>

<style scoped>
.ph-board__rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ph-board__row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--ph-space-1, 4px) 0;
}

.ph-board__subject {
  color: var(--ph-color-link, var(--color-primary-element));
  font-weight: 600;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.ph-board__subject:hover,
.ph-board__subject:focus-visible {
  text-decoration: underline;
}

.ph-board__meta {
  font-size: var(--ph-text-xs, 12px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-board__comments {
  margin-left: var(--ph-space-1, 4px);
  padding: 0 var(--ph-space-2, 8px);
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-primary-soft, var(--color-background-hover));
}


</style>
