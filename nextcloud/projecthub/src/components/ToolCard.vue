<script setup>
// Tool card: the header links to the tool; the default slot previews its content.
// Preview rows carry their own links, so the body must never sit inside the anchor.
// Instead the header link is stretched over the whole card (::after), and links
// inside the body are lifted above it, so the card is one click target without
// nesting anchors.
import PhIcon from './PhIcon.vue'

defineProps({
  title: { type: String, required: true },
  href: { type: String, default: '' },
  icon: { type: String, required: true },
  badge: { type: Number, default: null },
  // Optional one-line description under the title.
  subtitle: { type: String, default: '' },
})
</script>

<template>
  <article class="ph-tool">
    <component :is="href ? 'a' : 'div'" class="ph-tool__head" :href="href || undefined">
      <span class="ph-tool__icon" aria-hidden="true">
        <PhIcon :name="icon" :size="22" />
      </span>
      <span class="ph-tool__titles">
        <h3 class="ph-tool__title">{{ title }}</h3>
        <span v-if="subtitle" class="ph-tool__subtitle">{{ subtitle }}</span>
      </span>
      <span v-if="badge !== null && badge > 0" class="ph-tool__badge">{{ badge }}</span>
      <span v-if="href" class="ph-tool__arrow" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M9 6l6 6-6 6" />
        </svg>
      </span>
    </component>
    <div class="ph-tool__body">
      <slot />
    </div>
  </article>
</template>

<style scoped>
.ph-tool {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  height: 100%;
  min-height: 176px;
  box-sizing: border-box;
  padding: var(--ph-space-3, 12px) var(--ph-space-4, 16px) var(--ph-space-4, 16px);
  border-radius: var(--ph-radius-lg, var(--border-radius-large, 12px));
  background: var(--ph-color-surface-raised, var(--color-main-background));
  border: 1px solid var(--ph-color-border, var(--color-border));
  box-shadow: var(--ph-shadow-card, none);
  color: var(--ph-color-text, var(--color-main-text));
  font-family: var(--ph-font-body, var(--font-face));
  transition: box-shadow 0.15s ease;
}

.ph-tool:hover {
  box-shadow: var(--ph-shadow-raised, var(--ph-shadow-card, none));
}

.ph-tool__head {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  min-height: 44px;
  margin: 0 calc(var(--ph-space-2, 8px) * -1);
  padding: 0 var(--ph-space-2, 8px);
  border-radius: var(--ph-radius-md, 8px);
  color: inherit;
  text-decoration: none;
}

.ph-tool__head:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-tool__icon {
  display: inline-flex;
  flex: none;
  color: var(--ph-color-link, var(--color-primary-element));
}

.ph-tool__titles {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
}

.ph-tool__subtitle {
  font-size: var(--ph-text-sm, 14px);
  line-height: 1.3;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-tool__title {
  min-width: 0;
  margin: 0;
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-lg, 16px);
  font-weight: 700;
  line-height: 1.25;
  color: var(--ph-color-text, var(--color-main-text));
}

.ph-tool__badge {
  flex: none;
  min-width: 22px;
  padding: 0 var(--ph-space-2, 8px);
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-primary, var(--color-primary-element));
  color: var(--ph-color-primary-contrast, var(--color-primary-element-text));
  font-size: var(--ph-text-xs, 12px);
  font-weight: 700;
  line-height: 22px;
  text-align: center;
}

.ph-tool__arrow {
  display: inline-flex;
  flex: none;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-tool__head:hover .ph-tool__title {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.ph-tool__body {
  min-width: 0;
  flex: 1 1 auto;
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  line-height: 1.4;
}

@media (prefers-reduced-motion: reduce) {
  .ph-tool {
    transition: none;
  }
}

/* Whole-card click target: the header link's ::after covers the article. */
.ph-tool__head[href]::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}

.ph-tool:has(.ph-tool__head[href]) {
  cursor: pointer;
}

.ph-tool:has(.ph-tool__head[href]:hover) {
  border-color: var(--ph-color-primary, var(--color-primary-element));
  box-shadow: var(--ph-shadow-raised, var(--ph-shadow-card, none));
}

.ph-tool:has(.ph-tool__head[href]:focus-visible) {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

/* Item links inside the card stay individually clickable above the overlay. */
.ph-tool__body :deep(a),
.ph-tool__body :deep(button),
.ph-tool__body :deep(input),
.ph-tool__body :deep(select),
.ph-tool__body :deep(textarea),
.ph-tool__body :deep(label) {
  position: relative;
  z-index: 1;
}
</style>
