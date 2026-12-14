<script setup>
import { computed } from 'vue'
import PreviewShell from './PreviewShell.vue'
import { dateBlock, formatTimeRange } from '../../lib/format.js'

const props = defineProps({
  status: { type: String, default: 'ready' },
  data: { type: Object, default: null },
  href: { type: String, default: '' },
  locale: { type: String, default: undefined },
  now: { type: Number, default: () => Date.now() },
})

const events = computed(() => (Array.isArray(props.data?.events) ? props.data.events.slice(0, 3) : []))
</script>

<template>
  <PreviewShell
    :status="status"
    :valid="Array.isArray(data?.events)"
    :empty="events.length === 0"
    empty-text="Nothing on the schedule"
  >
    <ul class="ph-rows">
      <li v-for="(ev, i) in events" :key="ev.url || i" class="ph-row ph-event">
        <div v-if="ev.start !== null && ev.start !== undefined" class="ph-date" aria-hidden="true">
          <span class="ph-date__month">{{ dateBlock(ev.start, locale).month }}</span>
          <span class="ph-date__day">{{ dateBlock(ev.start, locale).day }}</span>
        </div>
        <div class="ph-row__main">
          <a v-if="ev.url" class="ph-row__link" :href="ev.url">{{ ev.title || 'Untitled event' }}</a>
          <span v-else class="ph-row__link">{{ ev.title || 'Untitled event' }}</span>
          <span v-if="formatTimeRange(ev, locale)" class="ph-row__meta">{{ formatTimeRange(ev, locale) }}</span>
        </div>
      </li>
    </ul>
  </PreviewShell>
</template>

<style scoped>
.ph-event {
  align-items: center;
}

.ph-date {
  flex: none;
  width: 40px;
  display: flex;
  flex-direction: column;
  align-items: center;
  line-height: 1;
}

.ph-date__month {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-xs, 11px);
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.ph-date__day {
  margin-top: 2px;
  color: var(--ph-color-text, var(--color-main-text));
  font-size: var(--ph-text-lg, 18px);
  font-weight: 700;
}
</style>
