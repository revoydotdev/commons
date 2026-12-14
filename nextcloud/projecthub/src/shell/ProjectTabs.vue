<script setup>
// The project strip, rendered into Nextcloud's own header (after the logo, before search,
// notifications and the user menu), so a project page has a single top row. Same markup
// and classes as #projecthub-bar (src/bar/bar.js): css/bar.css styles both.
const props = defineProps({
  project: { type: Object, required: true },
  tabs: { type: Array, required: true },
  current: { type: String, required: true },
})
const hasHeader = typeof document !== 'undefined' && !!document.querySelector('#header .header-start')
const landing = props.project.landingUrl || '/index.php/apps/projecthub/'
</script>

<template>
  <Teleport to="#header .header-start" :disabled="!hasHeader">
    <nav id="projecthub-bar" class="ph-tabs" :aria-label="`${project.name} sections`">
      <a class="ph-bar__back" :href="landing" aria-label="Go back to all groups">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M19 12H5M11 18l-6-6 6-6" />
        </svg>
        <span class="ph-bar__back-label">All Groups</span>
      </a>
      <a class="ph-bar__name" :href="tabs[0].url" data-ph-tab="home">{{ project.name }}</a>
      <ul class="ph-bar__tabs">
        <li v-for="t in tabs" :key="t.key">
          <a
            class="ph-bar__tab"
            :class="{ 'ph-bar__tab--current': t.key === current }"
            :href="t.url"
            :data-ph-tab="t.key"
            :aria-current="t.key === current ? 'page' : null"
          >{{ t.label }}</a>
        </li>
      </ul>
    </nav>
  </Teleport>
</template>
