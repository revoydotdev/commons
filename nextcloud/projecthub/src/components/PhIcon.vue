<script setup>
import { computed } from 'vue'
import { iconUrl } from '../lib/icons.js'

// Bespoke icon drawn as a CSS mask so colour comes from a token (default: current text colour).
const props = defineProps({
  name: { type: String, required: true },
  size: { type: Number, default: 20 },
})

const style = computed(() => {
  const url = `url("${iconUrl(props.name)}")`
  return {
    width: `${props.size}px`,
    height: `${props.size}px`,
    maskImage: url,
    WebkitMaskImage: url,
  }
})
</script>

<template>
  <span class="ph-icon" aria-hidden="true" :style="style" />
</template>

<style scoped>
.ph-icon {
  display: inline-block;
  flex: none;
  background-color: var(--ph-icon-color, currentColor);
  mask-repeat: no-repeat;
  mask-position: center;
  mask-size: contain;
  -webkit-mask-repeat: no-repeat;
  -webkit-mask-position: center;
  -webkit-mask-size: contain;
}
</style>
