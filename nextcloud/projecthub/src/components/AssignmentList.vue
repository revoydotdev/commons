<script setup>
import { formatDue } from '../lib/format.js'

defineProps({
  status: { type: String, default: 'loading' },
  cards: { type: Array, default: () => [] },
})

const locale = document.documentElement.lang || undefined
</script>

<template>
  <div class="ph-panel-body">
    <p v-if="status === 'loading'" class="ph-muted">Loading assignments…</p>
    <p v-else-if="status === 'error'" class="ph-muted" role="status">Couldn't load assignments.</p>
    <p v-else-if="!cards.length" class="ph-muted">Nothing assigned to you here</p>
    <ul v-else class="ph-assign">
      <li v-for="c in cards" :key="c.id" class="ph-assign__item">
        <a class="ph-assign__title" :href="c.url">{{ c.title }}</a>
        <span class="ph-muted">
          <span v-if="c.due">{{ formatDue(c.due, Date.now(), locale) }} · </span>{{ c.stack }}
        </span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.ph-panel-body {
  font-family: var(--ph-font-body, var(--font-face));
  color: var(--ph-color-text, var(--color-main-text));
  font-size: var(--ph-text-sm, 14px);
}

.ph-assign {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ph-assign__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--ph-space-3, 12px) 0;
  border-bottom: 1px solid var(--ph-color-border, var(--color-border));
}

.ph-assign__title {
  font-weight: 600;
  color: var(--ph-color-text, var(--color-main-text));
  text-decoration: none;
}

.ph-assign__title:hover {
  text-decoration: underline;
}

.ph-assign__title:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-muted {
  margin: 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}
</style>
