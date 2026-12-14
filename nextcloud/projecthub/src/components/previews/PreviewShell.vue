<script setup>
// Shared loading / error / empty frame for the tool previews. The default slot is
// rendered only when there is real content.
import { computed } from 'vue'

const props = defineProps({
  status: { type: String, default: 'ready' },
  // False when a "ready" payload is null or the wrong shape: show the error state, never the empty one.
  valid: { type: Boolean, default: true },
  empty: { type: Boolean, default: false },
  emptyText: { type: String, default: '' },
})

const state = computed(() => (props.status === 'ready' && !props.valid ? 'error' : props.status))
</script>

<template>
  <div class="ph-preview">
    <template v-if="state === 'loading'">
      <div class="ph-preview__skeleton" aria-hidden="true">
        <span class="ph-preview__line" />
        <span class="ph-preview__line ph-preview__line--short" />
        <span class="ph-preview__line" />
      </div>
      <span class="ph-visually-hidden">Loading</span>
    </template>
    <p v-else-if="state === 'error'" class="ph-preview__error">Couldn't load this right now.</p>
    <div v-else-if="empty" class="ph-preview__empty">
      <p class="ph-preview__empty-text">{{ emptyText }}</p>
    </div>
    <slot v-else />
  </div>
</template>

<style scoped>
.ph-preview {
  font-size: var(--ph-text-sm, 14px);
}

.ph-preview__skeleton {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  padding: var(--ph-space-1, 4px) 0;
}

.ph-preview__line {
  display: block;
  height: 12px;
  width: 100%;
  border-radius: var(--ph-radius-sm, 4px);
  background: var(--ph-color-border, var(--color-border));
  animation: ph-preview-pulse 1.4s ease-in-out infinite;
}

.ph-preview__line--short {
  width: 60%;
}

@keyframes ph-preview-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .ph-preview__line {
    animation: none;
  }
}

.ph-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
  padding: 0;
}

.ph-preview__error {
  margin: 0;
  color: var(--ph-color-error, var(--color-error));
}

.ph-preview__empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--ph-space-1, 4px);
  padding: var(--ph-space-2, 8px) 0;
}


.ph-preview__empty-text {
  margin: 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}




/* Shared list-row styles used by the preview components via :deep. */
.ph-preview :deep(.ph-rows) {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.ph-preview {
  min-width: 0;
}

.ph-preview :deep(.ph-row) {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  min-height: 32px;
  padding: var(--ph-space-1, 4px) 0;
  border-top: 1px solid var(--ph-color-border, var(--color-border));
}

.ph-preview :deep(.ph-row:first-child) {
  border-top: none;
}

.ph-preview :deep(.ph-row__main) {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.ph-preview :deep(.ph-row__link) {
  color: var(--ph-color-link, var(--ph-color-primary, var(--color-primary-element)));
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ph-preview :deep(.ph-row__link:hover) {
  text-decoration: underline;
}

.ph-preview :deep(.ph-row__meta) {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-xs, 12px);
}

.ph-preview :deep(.ph-chip) {
  flex: none;
  padding: 0 var(--ph-space-2, 8px);
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-surface, var(--color-background-dark));
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-xs, 12px);
  line-height: 20px;
  white-space: nowrap;
}

.ph-preview :deep(.ph-chip--error) {
  background: var(--ph-color-error, var(--color-error));
  color: var(--ph-color-primary-contrast, var(--color-primary-element-text));
}

.ph-preview :deep(.ph-chip--overdue) {
  color: var(--ph-color-error, var(--color-error));
  background: var(--ph-color-surface, var(--color-background-dark));
  font-weight: 600;
}

.ph-preview :deep(.ph-chip--today) {
  color: var(--ph-color-warning, var(--color-warning));
  background: var(--ph-color-surface, var(--color-background-dark));
  font-weight: 600;
}

@media (max-width: 600px) {
  .ph-preview :deep(.ph-row) {
    min-height: 44px;
  }
}
</style>
