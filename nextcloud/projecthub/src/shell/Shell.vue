<script setup>
// Tab shell for /p/{id}/<tab>. Owns routing (History API) and renders the
// project's views. Home is the existing App.vue; the other tabs are route
// components that take a `projectId` prop (see views.js for the contract).
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { loadState } from '@nextcloud/initial-state'
import App from '../App.vue'
import ProjectTabs from './ProjectTabs.vue'
import { VIEWS } from './views.js'
import { parseRoute, routeForAnchor, tabUrl } from './router.js'
import { createViewCache } from './viewCache.js'
import { getWriteVersion, installWriteTracker } from './writeTracker.js'

installWriteTracker()

const project = loadState('projecthub', 'project')
const links = project.links || {}

const initial = parseRoute(window.location.pathname, project.id)
const route = ref(initial || { tab: 'home', rest: '', base: window.location.pathname.replace(/\/$/, '') })
const base = initial ? initial.base : route.value.base

provide('phRoute', route)
provide('phNavigate', navigate)

const tabs = computed(() => {
  const out = [
    { key: 'home', label: 'Home', url: base },
    { key: 'files', label: 'Files - Folders', url: tabUrl(base, 'files') },
    { key: 'todos', label: 'To-Dos', url: tabUrl(base, 'todos') },
    { key: 'schedule', label: 'Calendar', url: tabUrl(base, 'schedule') },
    { key: 'board', label: 'Message Board', url: tabUrl(base, 'board') },
  ]
  if (links.talk && !/\/call\/?$/.test(String(links.talk).split(/[?#]/)[0])) {
    out.push({ key: 'chat', label: 'Talk', url: links.talk })
  }
  return out
})

const HOME = { component: App, props: {}, refreshesOnActivate: false }
const view = computed(() => (route.value.tab === 'home' ? HOME : VIEWS[route.value.tab]))

// Tab views stay alive (KeepAlive). Views that refresh themselves in onActivated are always
// reused; the others are reused only while fresh (see viewCache.js), else remounted by
// bumping their generation, which changes the KeepAlive key.
const viewCache = createViewCache()
const genTick = ref(0)
const keyFor = (tab) => `${project.id}:${tab}:${viewCache.generation(tab)}`
const viewKey = computed(() => {
  genTick.value // eslint-disable-line no-unused-expressions
  return keyFor(route.value.tab)
})
const viewAttrs = computed(() => {
  if (route.value.tab === 'home' || !view.value) return {}
  return { class: 'ph-shell__view', ...view.value.props, projectId: project.id, rest: route.value.rest }
})

watch(() => route.value.tab, (next, prev) => {
  const left = VIEWS[prev] || (prev === 'home' ? HOME : null)
  if (left && !left.refreshesOnActivate) viewCache.deactivated(prev, getWriteVersion())
  const entering = VIEWS[next] || (next === 'home' ? HOME : null)
  if (entering && !entering.refreshesOnActivate && viewCache.shouldRemount(next, Date.now(), getWriteVersion())) {
    viewCache.bump(next)
    genTick.value++
  }
}, { flush: 'sync' })

function setTitle() {
  const tab = tabs.value.find((t) => t.key === route.value.tab)
  document.title = `${tab && tab.key !== 'home' ? tab.label + ' - ' : ''}${project.name} - ${document.title.split(' - ').pop()}`
}

function navigate(next, { replace = false } = {}) {
  const url = tabUrl(base, next.tab, next.rest || '') + (next.search || '') + (next.hash || '')
  window.history[replace ? 'replaceState' : 'pushState']({}, '', url)
  route.value = { tab: next.tab, rest: next.rest || '', base }
  window.scrollTo(0, 0)
}

function onClick(ev) {
  const a = ev.target instanceof Element ? ev.target.closest('a[href]') : null
  const next = routeForAnchor(a, ev, project.id)
  if (!next) return
  ev.preventDefault()
  navigate(next)
}

function onPop() {
  route.value = parseRoute(window.location.pathname, project.id) || { tab: 'home', rest: '', base }
}

onMounted(() => {
  document.body.classList.add('ph-in-project')
  document.addEventListener('click', onClick)
  window.addEventListener('popstate', onPop)
})
onBeforeUnmount(() => {
  document.body.classList.remove('ph-in-project')
  document.removeEventListener('click', onClick)
  window.removeEventListener('popstate', onPop)
})
</script>

<template>
  <div class="ph-shell" :data-ph-tab="route.tab">
    <ProjectTabs :project="project" :tabs="tabs" :current="route.tab" />
    <KeepAlive :max="6">
      <component :is="view.component" v-if="view" :key="viewKey" v-bind="viewAttrs" />
    </KeepAlive>
  </div>
</template>

<style scoped>
/* Every tab view shares the home page's centred column. */
.ph-shell__view {
  box-sizing: border-box;
  width: 100%;
  max-width: 1200px;
  margin-inline: auto;
}

/* The To-Dos board is a horizontal workspace: it uses the whole viewport
   instead of the 1200px reading column, so wider screens show more columns. */
.ph-shell[data-ph-tab='todos'] .ph-shell__view {
  max-width: none;
}
</style>
