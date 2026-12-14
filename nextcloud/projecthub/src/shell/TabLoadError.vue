<script setup>
// Shown when a tab's code chunk fails to load. The usual cause is a deploy while the page
// was open: the old chunk names are gone, and only a reload fetches the new ones.
function reload() {
  window.location.reload()
}
</script>

<template>
  <section class="ph-tab-error" role="alert">
    <p>This page could not be loaded. The site may have been updated since you opened it.</p>
    <button type="button" class="ph-tab-error__btn" @click="reload">Reload the page</button>
  </section>
</template>

<style scoped>
.ph-tab-error {
  max-width: 1200px;
  margin: 0 auto;
  padding: var(--ph-space-8, 32px) var(--ph-space-4, 16px);
  color: var(--ph-color-text, var(--color-main-text));
}
.ph-tab-error__btn {
  margin-top: var(--ph-space-2, 8px);
}
</style>
