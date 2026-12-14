<script setup>
import { computed } from 'vue'
import { monthDays, groupEventsByDay, dayKey, dayLabel, timeLabel } from './dates.js'

const props = defineProps({
  cursor: { type: Date, required: true },
  events: { type: Array, default: () => [] },
  locale: { type: String, default: undefined },
})

defineEmits(['open'])

const groups = computed(() => {
  const days = monthDays(props.cursor)
  const buckets = groupEventsByDay(props.events, days)
  return days
    .map((day) => ({ day, key: dayKey(day), items: buckets.get(dayKey(day)) || [] }))
    .filter((group) => group.items.length > 0)
    .map((group) => ({ ...group, label: dayLabel(group.day, props.locale) }))
})

function timeText(ev) {
  if (ev.allDay) return 'All day'
  const start = timeLabel(ev.start, props.locale)
  return ev.end && ev.end > ev.start ? `${start} to ${timeLabel(ev.end, props.locale)}` : start
}
</script>

<template>
  <div class="ph-sched-agenda">
    <p v-if="groups.length === 0" class="ph-sched__empty">No events this month</p>
    <section v-for="group in groups" :key="group.key" class="ph-sched-agenda__day" :aria-labelledby="`agenda-${group.key}`">
      <h3 :id="`agenda-${group.key}`" class="ph-sched-agenda__heading">{{ group.label }}</h3>
      <ul class="ph-sched-agenda__list">
        <li v-for="ev in group.items" :key="`${ev.href || ev.uid || ev.title}-${ev.start.getTime()}-${group.key}`">
          <button type="button" class="ph-sched-agenda__item" @click="$emit('open', ev)">
            <span class="ph-sched-agenda__time">{{ timeText(ev) }}</span>
            <span class="ph-sched-agenda__main">
              <span class="ph-sched-agenda__title">{{ ev.title || 'Untitled event' }}</span>
              <span v-if="ev.location" class="ph-sched-agenda__meta">{{ ev.location }}</span>
              <span v-if="ev.recurring" class="ph-sched-agenda__meta">Repeats</span>
            </span>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
.ph-sched-agenda {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-4, 16px);
  color: var(--ph-color-text, var(--color-main-text));
}

.ph-sched__empty {
  margin: var(--ph-space-5, 24px) 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  text-align: center;
}

.ph-sched-agenda__heading {
  margin: 0 0 var(--ph-space-2, 8px);
  font-size: var(--ph-text-sm, 14px);
  font-weight: 700;
}

.ph-sched-agenda__list {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-1, 4px);
  margin: 0;
  padding: 0;
  list-style: none;
}

.ph-sched-agenda__item {
  display: flex;
  align-items: flex-start;
  gap: var(--ph-space-3, 12px);
  width: 100%;
  padding: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ph-sched-agenda__item:hover {
  border-color: var(--ph-color-primary, #8a2be2);
}

.ph-sched-agenda__time {
  flex: none;
  width: 110px;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-xs, 12px);
  font-variant-numeric: tabular-nums;
}

.ph-sched-agenda__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ph-sched-agenda__title {
  font-weight: 600;
}

.ph-sched-agenda__meta {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-xs, 12px);
}

:focus-visible {
  outline: 2px solid var(--ph-color-primary, #8a2be2);
  outline-offset: 2px;
}

@media (max-width: 480px) {
  .ph-sched-agenda__item {
    flex-direction: column;
    gap: 2px;
  }

  .ph-sched-agenda__time {
    width: auto;
  }
}
</style>
