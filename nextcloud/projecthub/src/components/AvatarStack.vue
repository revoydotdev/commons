<script setup>
import { computed, reactive } from 'vue'
import { avatarUrl } from '../lib/avatar.js'

// Plain <img> on the Nextcloud avatar route (NcAvatar drags in CSS imports that vitest cannot load).
const props = defineProps({
  members: { type: Array, default: () => [] },
  total: { type: Number, default: 0 },
  label: { type: String, default: 'members' },
})

const MAX_SHOWN = 7
// Square slot, overlap capped at 15% of the diameter so initials never sit under a neighbour.
const SIZE = 40
const OVERLAP = 6
const RING = 2

const shown = computed(() => (props.members || []).slice(0, MAX_SHOWN))
const extra = computed(() => Math.max(0, props.total - shown.value.length))
const failed = reactive({})

const sizeStyle = { width: `${SIZE}px`, height: `${SIZE}px` }

// Earlier avatars sit on top of later ones, so each gets a descending z-index.
function itemStyle(i) {
  return {
    ...sizeStyle,
    zIndex: shown.value.length - i,
    marginInlineStart: i === 0 ? '0px' : `-${OVERLAP}px`,
  }
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  const first = parts[0][0]
  const last = parts.length > 1 ? parts[parts.length - 1][0] : ''
  return (first + last).toUpperCase()
}
</script>

<template>
  <div class="ph-avatars" role="group" :aria-label="`${total} ${label}`" :style="{ minHeight: `${SIZE}px` }">
    <template v-for="(m, i) in shown" :key="m.uid">
      <span
        v-if="failed[m.uid]"
        class="ph-avatars__item ph-avatars__ring ph-avatars__initials"
        :style="{ ...itemStyle(i), fontSize: `${Math.round(SIZE * 0.4)}px` }"
        :title="m.displayName"
        role="img"
        :aria-label="m.displayName"
      >{{ initials(m.displayName) }}</span>
      <img
        v-else
        class="ph-avatars__item ph-avatars__ring"
        :style="itemStyle(i)"
        :src="avatarUrl(m.uid, SIZE * 2)"
        :alt="m.displayName"
        :title="m.displayName"
        :width="SIZE"
        :height="SIZE"
        loading="lazy"
        @error="failed[m.uid] = true"
      />
    </template>
    <span
      v-if="extra > 0"
      class="ph-avatars__more ph-avatars__ring"
      :style="{ height: `${SIZE}px`, minWidth: `${SIZE}px` }"
    >+{{ extra }}</span>
  </div>
</template>

<style scoped>
.ph-avatars {
  display: flex;
  align-items: center;
}

.ph-avatars__item {
  position: relative;
  box-sizing: border-box;
  flex: none;
  border-radius: 50%;
  object-fit: cover;
  background: var(--ph-color-surface-raised, var(--color-background-dark));
}

.ph-avatars__initials {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  line-height: 1;
  font-weight: 600;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-avatars__ring {
  border: 2px solid var(--ph-color-surface, var(--color-main-background));
}

.ph-avatars__more {
  position: relative;
  box-sizing: border-box;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-inline-start: var(--ph-space-2, 8px);
  padding: 0 var(--ph-space-2, 8px);
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-surface-raised, var(--color-background-dark));
  font-size: var(--ph-text-xs, 12px);
  font-weight: 600;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}
</style>
