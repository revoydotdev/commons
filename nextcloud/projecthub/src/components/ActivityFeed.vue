<script setup>
import { computed, ref } from 'vue'
import { relativeTime } from '../lib/format.js'
import { groupByDay } from '../lib/group.js'
import { avatarUrl } from '../lib/avatar.js'
import PhIcon from './PhIcon.vue'

const props = defineProps({
  status: { type: String, default: 'loading' },
  items: { type: Array, default: () => [] },
  initial: { type: Number, default: 8 },
})

const expanded = ref(false)
const locale = document.documentElement.lang || undefined

const hiddenCount = computed(() => Math.max(0, props.items.length - props.initial))
const visible = computed(() => (expanded.value ? props.items : props.items.slice(0, props.initial)))
const groups = computed(() => groupByDay(visible.value, Date.now(), locale))

function iso(ts) {
  return new Date(Number(ts) * 1000).toISOString()
}

function hasTs(ts) {
  return ts !== null && ts !== undefined && ts !== '' && !Number.isNaN(Number(ts))
}

function isSystem(actor) {
  return !actor || actor === 'System'
}

function initialOf(a) {
  const name = (a.displayName || a.actor || '?').trim()
  return name.charAt(0).toUpperCase() || '?'
}

function timeText(ts) {
  return hasTs(ts) ? relativeTime(ts, Date.now(), locale) : ''
}
</script>

<template>
  <div class="ph-panel-body">
    <p v-if="status === 'loading'" class="ph-muted">Loading activity…</p>
    <p v-else-if="status === 'error'" class="ph-muted" role="status">Couldn't load activity.</p>
    <div v-else-if="!items.length" class="ph-empty">
      <PhIcon class="ph-empty__icon" name="activity" :size="40" />
      <p class="ph-empty__title">No activity yet</p>
      <p class="ph-muted">Files, comments and new members will show up here as the group gets going.</p>
    </div>
    <template v-else>
      <section v-for="g in groups" :key="g.key" class="ph-day" :aria-label="g.label">
        <h3 class="ph-day__label">{{ g.label }}</h3>
        <ol class="ph-feed">
          <li v-for="(a, i) in g.items" :key="`${g.key}-${i}`" class="ph-feed__item">
            <img
              v-if="!isSystem(a.actor)"
              class="ph-feed__avatar"
              :src="avatarUrl(a.actor, 56)"
              alt=""
              width="28"
              height="28"
              loading="lazy"
            />
            <span v-else class="ph-feed__avatar ph-feed__avatar--neutral" aria-hidden="true">{{ initialOf(a) }}</span>
            <div class="ph-feed__body">
              <p class="ph-feed__line">
                <span class="ph-feed__actor">{{ a.displayName || a.actor }}</span>
                <a v-if="a.url" class="ph-feed__summary ph-feed__link" :href="a.url">{{ a.summary }}</a>
                <span v-else class="ph-feed__summary">{{ a.summary }}</span>
              </p>
              <time v-if="hasTs(a.ts)" class="ph-muted ph-feed__time" :datetime="iso(a.ts)">{{ timeText(a.ts) }}</time>
            </div>
          </li>
        </ol>
      </section>
      <button
        v-if="hiddenCount > 0"
        type="button"
        class="ph-feed__toggle"
        :aria-expanded="expanded ? 'true' : 'false'"
        @click="expanded = !expanded"
      >
        {{ expanded ? 'Show less' : `Show more (${hiddenCount})` }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.ph-panel-body {
  font-family: var(--ph-font-body, var(--font-face));
  color: var(--ph-color-text, var(--color-main-text));
  font-size: var(--ph-text-sm, 14px);
}

.ph-day + .ph-day {
  margin-top: var(--ph-space-3, 12px);
}

.ph-day__label {
  position: sticky;
  top: 0;
  z-index: 1;
  margin: 0;
  padding: var(--ph-space-2, 8px) 0;
  background: var(--ph-color-surface, var(--color-main-background));
  font-size: var(--ph-text-xs, 12px);
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-feed {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ph-feed__item {
  display: flex;
  align-items: flex-start;
  gap: var(--ph-space-3, 12px);
  padding: var(--ph-space-3, 12px) 0;
  border-bottom: 1px solid var(--ph-color-border, var(--color-border));
}

.ph-feed__avatar {
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  box-sizing: border-box;
  border-radius: 50%;
  object-fit: cover;
  border: 2px solid var(--ph-color-surface, var(--color-main-background));
  box-shadow: 0 0 0 1px var(--ph-color-border, var(--color-border));
  background: var(--ph-color-surface-raised, var(--color-background-dark));
}

.ph-feed__avatar--neutral {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--ph-text-xs, 12px);
  font-weight: 700;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-feed__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ph-feed__line {
  margin: 0;
  overflow-wrap: anywhere;
}

.ph-feed__actor {
  font-weight: 600;
  margin-inline-end: var(--ph-space-1, 4px);
}

.ph-feed__time {
  font-size: var(--ph-text-xs, 12px);
}

.ph-feed__toggle {
  display: block;
  min-height: 44px;
  width: 100%;
  margin-top: var(--ph-space-2, 8px);
  padding: 0 var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  color: var(--ph-color-link, var(--ph-color-primary, var(--color-primary-element)));
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.ph-feed__toggle:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--ph-space-1, 4px);
  padding: var(--ph-space-6, 24px) var(--ph-space-4, 16px);
  text-align: center;
}

.ph-empty__icon {
  width: 40px;
  height: 40px;
  margin-bottom: var(--ph-space-2, 8px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-empty__title {
  margin: 0;
  font-weight: 600;
  color: var(--ph-color-text, var(--color-main-text));
}

.ph-muted {
  margin: 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

@media (prefers-reduced-motion: reduce) {
  .ph-feed__toggle {
    transition: none;
  }
}
.ph-feed__link {
  color: var(--ph-color-link, var(--color-primary-element));
  text-decoration: none;
}

.ph-feed__link:hover,
.ph-feed__link:focus-visible {
  text-decoration: underline;
}
</style>
