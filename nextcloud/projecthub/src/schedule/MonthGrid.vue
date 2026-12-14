<script setup>
import { computed } from 'vue'
import {
  monthGrid,
  groupEventsByDay,
  isSameDay,
  isSameMonth,
  dayKey,
  dayLabel,
  timeLabel,
  weekdayLabels,
} from './dates.js'

const MAX_CHIPS = 3

const props = defineProps({
  cursor: { type: Date, required: true },
  events: { type: Array, default: () => [] },
  today: { type: Date, default: () => new Date() },
  canCreate: { type: Boolean, default: false },
  locale: { type: String, default: undefined },
})

const emit = defineEmits(['create', 'open', 'more'])

const weeks = computed(() => monthGrid(props.cursor))
const buckets = computed(() => groupEventsByDay(props.events, weeks.value.flat()))
const weekdays = computed(() => weekdayLabels(props.locale))

function cellModel(day) {
  const items = buckets.value.get(dayKey(day)) || []
  return {
    key: dayKey(day),
    day,
    label: dayLabel(day, props.locale),
    inMonth: isSameMonth(day, props.cursor),
    isToday: isSameDay(day, props.today),
    visible: items.slice(0, MAX_CHIPS),
    hidden: Math.max(0, items.length - MAX_CHIPS),
  }
}

const rows = computed(() => weeks.value.map((week) => week.map(cellModel)))

function chipTitle(ev) {
  return ev.title || 'Untitled event'
}

function chipLabel(ev) {
  const base = chipTitle(ev)
  if (ev.allDay) return base
  return `${timeLabel(ev.start, props.locale)} ${base}`
}

function onBodyClick(day, event) {
  if (props.canCreate && event.target === event.currentTarget) emit('create', day)
}
</script>

<template>
  <div class="ph-sched-month">
    <div class="ph-sched-month__weekdays" aria-hidden="true">
      <span v-for="name in weekdays" :key="name" class="ph-sched-month__weekday">{{ name }}</span>
    </div>
    <div class="ph-sched-month__grid">
      <template v-for="(row, ri) in rows" :key="ri">
        <div
          v-for="cell in row"
          :key="cell.key"
          class="ph-sched-cell"
          :class="{ 'is-outside': !cell.inMonth, 'is-today': cell.isToday }"
          :data-date="cell.key"
        >
          <button
            v-if="canCreate"
            type="button"
            class="ph-sched-cell__date"
            :aria-current="cell.isToday ? 'date' : undefined"
            :aria-label="`Add event on ${cell.label}`"
            @click="emit('create', cell.day)"
          >{{ cell.day.getDate() }}</button>
          <span
            v-else
            class="ph-sched-cell__date"
            :aria-current="cell.isToday ? 'date' : undefined"
            :aria-label="cell.label"
          >{{ cell.day.getDate() }}</span>

          <div class="ph-sched-cell__body" @click="onBodyClick(cell.day, $event)">
            <button
              v-for="ev in cell.visible"
              :key="`${ev.href || ev.uid || ev.title}-${ev.start.getTime()}-${cell.key}`"
              type="button"
              class="ph-sched-chip"
              :class="{ 'ph-sched-chip--allday': ev.allDay }"
              :aria-label="`${chipLabel(ev)}${ev.recurring ? ', repeats' : ''}`"
              :title="chipLabel(ev)"
              @click.stop="emit('open', ev)"
            >
              <span v-if="!ev.allDay" class="ph-sched-chip__time" aria-hidden="true">{{ timeLabel(ev.start, locale) }}</span>
              <span class="ph-sched-chip__title" aria-hidden="true">{{ chipTitle(ev) }}</span>
              <svg
                v-if="ev.recurring"
                class="ph-sched-chip__repeat"
                viewBox="0 0 24 24"
                width="11"
                height="11"
                fill="none"
                stroke="currentColor"
                stroke-width="2.4"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M17 2l4 4-4 4" />
                <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                <path d="M7 22l-4-4 4-4" />
                <path d="M21 13v2a4 4 0 0 1-4 4H3" />
              </svg>
            </button>
            <button
              v-if="cell.hidden > 0"
              type="button"
              class="ph-sched-cell__more"
              :aria-label="`${cell.hidden} more events on ${cell.label}, show agenda`"
              @click="emit('more', cell.day)"
            >+{{ cell.hidden }} more</button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ph-sched-month {
  --cell-min: 64px;
  color: var(--ph-color-text, var(--color-main-text));
}

.ph-sched-month__weekdays,
.ph-sched-month__grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
}

.ph-sched-month__weekday {
  padding: var(--ph-space-1, 4px) 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-xs, 11px);
  font-weight: 700;
  text-align: center;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.ph-sched-month__grid {
  border-top: 1px solid var(--ph-color-border, var(--color-border));
  border-left: 1px solid var(--ph-color-border, var(--color-border));
}

.ph-sched-cell {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: var(--cell-min);
  padding: 2px;
  border-right: 1px solid var(--ph-color-border, var(--color-border));
  border-bottom: 1px solid var(--ph-color-border, var(--color-border));
  background: var(--ph-color-surface, var(--color-main-background));
}

.ph-sched-cell.is-outside {
  background: var(--ph-color-surface-raised, var(--color-background-dark));
}

.ph-sched-cell.is-outside .ph-sched-cell__date {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-sched-cell__date {
  align-self: flex-end;
  min-width: 26px;
  min-height: 26px;
  padding: 0 4px;
  border: 0;
  border-radius: var(--ph-radius-sm, 4px);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: var(--ph-text-sm, 13px);
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.ph-sched-cell__date:hover {
  background: var(--ph-color-primary-soft, rgba(138, 43, 226, 0.08));
}

.ph-sched-cell.is-today .ph-sched-cell__date {
  background: var(--ph-color-primary, #8a2be2);
  color: var(--ph-color-primary-contrast, #fff);
  font-weight: 700;
}

.ph-sched-cell__body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  min-height: 0;
}

.ph-sched-chip {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--ph-radius-sm, 4px);
  background: var(--ph-color-primary-soft, rgba(138, 43, 226, 0.08));
  color: var(--ph-color-primary-hover, #7b27cc);
  font: inherit;
  font-size: var(--ph-text-xs, 11px);
  line-height: 1.3;
  text-align: left;
  cursor: pointer;
}

.ph-sched-chip--allday {
  background: var(--ph-color-accent, #ffe3c2);
  color: var(--ph-color-text, #000);
}

.ph-sched-chip:hover {
  filter: brightness(0.96);
}

.ph-sched-chip__time {
  flex: none;
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}

.ph-sched-chip__title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ph-sched-chip__repeat {
  flex: none;
  opacity: 0.75;
}

.ph-sched-cell__more {
  align-self: flex-start;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font: inherit;
  font-size: var(--ph-text-xs, 11px);
  cursor: pointer;
}

.ph-sched-cell__more:hover {
  text-decoration: underline;
}

:focus-visible {
  outline: 2px solid var(--ph-color-primary, #8a2be2);
  outline-offset: 2px;
}

/* Phones: keep the 7-column grid readable by reducing chips to colour bars.
   The full title stays in aria-label and the agenda view shows details. */
@media (max-width: 600px) {
  .ph-sched-month {
    --cell-min: 52px;
  }

  .ph-sched-cell {
    padding: 1px;
  }

  .ph-sched-cell__date {
    align-self: center;
    min-width: 24px;
    min-height: 24px;
    font-size: 12px;
  }

  .ph-sched-chip {
    justify-content: center;
    padding: 2px;
    min-height: 6px;
  }

  .ph-sched-chip__time,
  .ph-sched-chip__title,
  .ph-sched-chip__repeat {
    display: none;
  }

  .ph-sched-chip::before {
    content: '';
    display: block;
    width: 100%;
    height: 4px;
    border-radius: 2px;
    background: currentColor;
  }

  .ph-sched-cell__more {
    font-size: 10px;
    padding: 0;
    text-align: center;
  }
}
</style>
