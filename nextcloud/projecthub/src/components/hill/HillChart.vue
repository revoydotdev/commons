<script setup>
// Hill chart: Deck cards from the Uphill, Crest and Downhill stacks on a hill curve,
// Done counted beside it. Rendered only when the board has all four stacks.
import { computed, ref } from 'vue'
import { VIEW, curvePath, curvePoint, layout, summaryText } from './geometry.js'

const props = defineProps({
  data: { type: Object, required: true },
  canChat: { type: Boolean, default: false },
})
const emit = defineEmits(['discuss'])

const path = curvePath()
const laid = computed(() => layout(props.data.phases))
const counts = computed(() => props.data.counts || {})
const summary = computed(() => summaryText(counts.value))
const crestX = curvePoint(0.5).x
const labels = [
  { key: 'uphill', text: 'Uphill', x: curvePoint(0.25).x },
  { key: 'crest', text: 'Crest', x: crestX },
  { key: 'downhill', text: 'Downhill', x: curvePoint(0.75).x },
]
const groups = computed(() =>
  ['uphill', 'crest', 'downhill'].map((k) => ({
    key: k,
    label: { uphill: 'Uphill', crest: 'Crest', downhill: 'Downhill' }[k],
    cards: props.data.phases?.[k] ?? [],
    total: counts.value[k] || 0,
  })),
)

// One row at a time asks "Post a link to this card in Project Chat?".
const confirming = ref(null)
function ask(card) {
  confirming.value = card.id
}
function post(card) {
  confirming.value = null
  emit('discuss', card)
}
</script>

<template>
  <div class="ph-hill">
    <p class="ph-hill__done" data-test="hill-done">Done: <strong>{{ counts.done || 0 }}</strong></p>
    <svg
      class="ph-hill__svg"
      :viewBox="`0 0 ${VIEW.w} ${VIEW.h}`"
      role="img"
      aria-labelledby="ph-hill-title ph-hill-desc"
      preserveAspectRatio="xMidYMid meet"
    >
      <title id="ph-hill-title">Hill chart</title>
      <desc id="ph-hill-desc">{{ summary }}</desc>
      <line class="ph-hill__base" :x1="VIEW.left" :y1="VIEW.base" :x2="VIEW.right" :y2="VIEW.base" />
      <line class="ph-hill__crest" :x1="crestX" :y1="VIEW.base - VIEW.peak - 20" :x2="crestX" :y2="VIEW.base" />
      <path class="ph-hill__curve" :d="path" fill="none" />
      <text
        v-for="l in labels"
        :key="l.key"
        class="ph-hill__label"
        :x="l.x"
        :y="l.key === 'crest' ? VIEW.base - VIEW.peak - 28 : VIEW.base + 22"
        text-anchor="middle"
      >{{ l.text }}</text>
      <a v-for="d in laid.dots" :key="d.id" :href="d.url" class="ph-hill__dot-link">
        <title>{{ d.title }}</title>
        <circle class="ph-hill__hit" :cx="d.x" :cy="d.y" r="14" />
        <circle :class="['ph-hill__dot', `ph-hill__dot--${d.phase}`]" :cx="d.x" :cy="d.y" r="7" />
      </a>
    </svg>

    <p v-if="laid.overflow.uphill + laid.overflow.crest + laid.overflow.downhill > 0" class="ph-hill__more">
      <span v-for="g in groups" :key="g.key">
        <template v-if="laid.overflow[g.key] > 0">+{{ laid.overflow[g.key] }} more in {{ g.label }}. </template>
      </span>
    </p>

    <div class="ph-hill__lists" data-test="hill-lists">
      <section v-for="g in groups" :key="g.key" class="ph-hill__group" :aria-label="`${g.label}, ${g.total} cards`">
        <h3 class="ph-hill__group-title">
          <span :class="['ph-hill__swatch', `ph-hill__swatch--${g.key}`]" aria-hidden="true" />
          {{ g.label }} <span class="ph-hill__count">{{ g.total }}</span>
        </h3>
        <ul v-if="g.cards.length" class="ph-hill__cards">
          <li v-for="card in g.cards" :key="card.id" class="ph-hill__card">
            <a :href="card.url" class="ph-hill__card-link">{{ card.title || 'Untitled' }}</a>
            <template v-if="canChat">
              <span v-if="confirming === card.id" class="ph-hill__ask">
                Post a link in Project Chat?
                <button type="button" class="ph-hill__btn ph-hill__btn--primary" @click="post(card)">Post</button>
                <button type="button" class="ph-hill__btn" @click="confirming = null">Cancel</button>
              </span>
              <button v-else type="button" class="ph-hill__btn" @click="ask(card)">Discuss in chat</button>
            </template>
          </li>
        </ul>
        <p v-else class="ph-hill__empty">Nothing here.</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.ph-hill {
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text, var(--color-main-text));
}

.ph-hill__done {
  margin: 0 0 var(--ph-space-2, 8px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-hill__svg {
  display: block;
  width: 100%;
  height: auto;
  max-height: 260px;
}

.ph-hill__curve {
  stroke: var(--ph-color-border, var(--color-border-dark));
  stroke-width: 3;
  stroke-linecap: round;
}

.ph-hill__base,
.ph-hill__crest {
  stroke: var(--ph-color-border, var(--color-border));
  stroke-width: 1;
  stroke-dasharray: 4 4;
}

.ph-hill__label {
  fill: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: 13px;
  font-weight: 700;
}

.ph-hill__hit {
  fill: transparent;
}

.ph-hill__dot {
  stroke: var(--ph-color-surface, var(--color-main-background));
  stroke-width: 2;
}

.ph-hill__dot--uphill,
.ph-hill__swatch--uphill { fill: var(--ph-color-primary, var(--color-primary-element)); background: var(--ph-color-primary, var(--color-primary-element)); }
.ph-hill__dot--crest,
.ph-hill__swatch--crest { fill: var(--ph-color-warning, #a66c16); background: var(--ph-color-warning, #a66c16); }
.ph-hill__dot--downhill,
.ph-hill__swatch--downhill { fill: var(--ph-color-success, #2e7d32); background: var(--ph-color-success, #2e7d32); }

.ph-hill__dot-link:focus-visible {
  outline: none;
}

.ph-hill__dot-link:focus-visible .ph-hill__dot {
  stroke: var(--ph-color-text, var(--color-main-text));
  stroke-width: 3;
}

.ph-hill__more {
  margin: 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-hill__lists {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--ph-space-3, 12px);
  margin-top: var(--ph-space-3, 12px);
}

.ph-hill__group-title {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  margin: 0 0 var(--ph-space-1, 4px);
  font-size: var(--ph-text-sm, 14px);
  font-weight: 700;
}

.ph-hill__swatch {
  width: 10px;
  height: 10px;
  border-radius: 50%;
}

.ph-hill__count {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-weight: 400;
}

.ph-hill__cards {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ph-hill__card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ph-space-2, 8px);
  padding: var(--ph-space-1, 4px) 0;
  min-height: 32px;
}

.ph-hill__card-link {
  color: var(--ph-color-link, var(--color-primary-element));
  text-decoration: none;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ph-hill__card-link:hover,
.ph-hill__card-link:focus-visible {
  text-decoration: underline;
}

.ph-hill__empty {
  margin: 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-hill__ask {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-2, 8px);
}

.ph-hill__btn {
  min-height: 32px;
  padding: 0 var(--ph-space-3, 12px);
  border-radius: var(--ph-radius-pill, 999px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  background: transparent;
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
  cursor: pointer;
}

.ph-hill__btn--primary {
  background: var(--ph-color-primary, var(--color-primary-element));
  border-color: transparent;
  color: var(--ph-color-primary-contrast, var(--color-primary-element-text));
}

.ph-hill__btn:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}

@media (min-width: 640px) {
  .ph-hill__lists {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
</style>
