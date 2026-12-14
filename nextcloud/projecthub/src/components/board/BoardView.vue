<script setup>
// Message Board route component, mounted by the shell at /p/{id}/board[/new|/<postId>].
import { computed, inject, nextTick, onActivated, onMounted, ref, watch } from 'vue'
import { generateUrl } from '@nextcloud/router'
import { fetchBoard } from '../../api.js'
import { relativeTime } from '../../lib/format.js'
import { parseBoardRest } from '../../lib/routes.js'
import PostForm from './PostForm.vue'
import PostView from './PostView.vue'

const props = defineProps({
  projectId: { type: Number, required: true },
  rest: { type: String, default: '' },
  locale: { type: String, default: undefined },
})
const emit = defineEmits(['changed'])
const navigate = inject('phNavigate', null)

const route = computed(() => parseBoardRest(props.rest))
const base = computed(() => generateUrl(`/apps/projecthub/p/${props.projectId}/board`))
const list = ref({ status: 'loading', data: null })
const title = ref(null)

const PAGE = 50
const loadingMore = ref(false)
const moreError = ref(false)

// A background refresh fetches the first page only (the server caps a page at 50). Older
// posts the reader already loaded with "Show older" are kept after it, so the list does not
// shrink under them.
function keepOlderPages(old, fresh) {
  if (!old || !Array.isArray(old.posts) || old.posts.length <= PAGE || !fresh || !Array.isArray(fresh.posts)) return fresh
  const seen = new Set(fresh.posts.map((p) => p.id))
  const last = fresh.posts[fresh.posts.length - 1]
  const at = last ? old.posts.findIndex((p) => p.id === last.id) : -1
  const tail = (at >= 0 ? old.posts.slice(at + 1) : old.posts.slice(PAGE)).filter((p) => !seen.has(p.id))
  return { ...fresh, posts: [...fresh.posts, ...tail] }
}

// Sequence guard: only the newest request may write, so a slow background refresh
// cannot overwrite a newer load.
let seq = 0
function load({ background = false } = {}) {
  const mine = ++seq
  listStale = false
  return fetchBoard(props.projectId, PAGE)
    .then((data) => {
      if (mine !== seq) return
      list.value = { status: 'ready', data: background ? keepOlderPages(list.value.data, data) : data }
    })
    .catch(() => {
      // A failed background refresh keeps whatever is already on screen.
      if (mine === seq && !(background && list.value.status === 'ready')) list.value = { status: 'error', data: null }
    })
}

// KeepAlive re-activation: onActivated also fires on the first mount, which already loads.
let activatedOnce = false
onActivated(() => {
  if (!activatedOnce) { activatedOnce = true; return }
  load({ background: true })
})

const hasMore = computed(() => {
  const d = list.value.data
  return !!d && Array.isArray(d.posts) && d.posts.length > 0 && d.posts.length < (d.total ?? 0)
})

// Older posts: the server pages by a (time, id) cursor, so pass the last id shown.
async function loadMore() {
  const d = list.value.data
  if (!d || loadingMore.value || !hasMore.value) return
  loadingMore.value = true
  moreError.value = false
  try {
    const next = await fetchBoard(props.projectId, PAGE, d.posts[d.posts.length - 1].id)
    const seen = new Set(d.posts.map((p) => p.id))
    const fresh = (next.posts || []).filter((p) => !seen.has(p.id))
    list.value = { status: 'ready', data: { ...d, ...next, posts: [...d.posts, ...fresh] } }
  } catch {
    moreError.value = true
  } finally {
    loadingMore.value = false
  }
}

function go(rest) {
  if (navigate) navigate({ tab: 'board', rest })
  else window.location.href = base.value + (rest ? '/' + rest : '')
}
const toList = () => go('')
// The list is off screen while a post or the new-post form is open, so a change made there only
// marks the list stale; it is refetched once when the list is shown again. Three comments in one
// visit cost one list fetch, not three.
let listStale = false
function changed() {
  if (route.value.view === 'list') load()
  else listStale = true
  emit('changed')
}
watch(() => route.value.view, (view) => { if (view === 'list' && listStale) load() })
function onCreated(post) {
  changed()
  go(String(post.id))
}

onMounted(load)
watch(() => props.rest, () => nextTick(() => title.value?.focus()))

const when = (ts) => relativeTime(ts, Date.now(), props.locale)
</script>

<template>
  <div class="ph-bv">
    <template v-if="route.view === 'list'">
      <div class="ph-bv__head">
        <h2 ref="title" class="ph-bv__title" tabindex="-1">Message Board</h2>
        <a v-if="list.data?.canPost" class="ph-bv__new" :href="`${base}/new`">New post</a>
        <a v-if="list.data?.canPost && list.data?.draft" class="ph-bv__draft" :href="`${base}/new`">Continue draft</a>
      </div>
      <p v-if="list.status === 'loading'" class="ph-bv__muted">Loading…</p>
      <p v-else-if="list.status === 'error' || list.data?.available === false" class="ph-bv__muted" role="status">The Message Board is not available right now.</p>
      <p v-else-if="!list.data.posts.length" class="ph-bv__muted">No posts yet.</p>
      <ul v-else class="ph-bv__list">
        <li v-for="p in list.data.posts" :key="p.id" class="ph-bv__item">
          <a class="ph-bv__subject" :href="`${base}/${p.id}`">{{ p.subject }}</a>
          <span class="ph-bv__meta">{{ p.author.displayName }} · {{ when(p.ts) }}<template v-if="p.comments"> · {{ p.comments }} {{ p.comments === 1 ? 'comment' : 'comments' }}</template></span>
          <span v-if="p.excerpt" class="ph-bv__excerpt">{{ p.excerpt }}</span>
        </li>
      </ul>
      <div v-if="list.status === 'ready' && hasMore" class="ph-bv__more">
        <button type="button" class="ph-bv__morebtn" :disabled="loadingMore" @click="loadMore">{{ loadingMore ? 'Loading…' : 'Load older posts' }}</button>
        <span v-if="moreError" class="ph-bv__muted" role="status">Couldn't load older posts. Try again.</span>
      </div>
    </template>
    <template v-else>
      <p><a :href="base" class="ph-bv__back" @click.prevent="toList">&larr; All posts</a></p>
      <h2 ref="title" class="ph-bv__title" tabindex="-1">{{ route.view === 'new' ? 'New post' : 'Message Board' }}</h2>
      <PostForm v-if="route.view === 'new'" :project-id="projectId" @created="onCreated" @cancel="toList" />
      <PostView v-else :key="route.postId" :project-id="projectId" :post-id="route.postId" :locale="locale" @back="toList" @changed="changed" />
    </template>
  </div>
</template>

<style scoped>
.ph-bv {
  box-sizing: border-box;
  max-width: 1200px;
  margin: 0 auto;
  padding: var(--ph-space-4, 16px);
  color: var(--ph-color-text, var(--color-main-text));
  font-family: var(--ph-font-body, var(--font-face));
}

.ph-bv__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: var(--ph-space-3, 12px);
  margin-bottom: var(--ph-space-3, 12px);
}

/* Title and New post sit together on the left; the shared bottom margin moves to the row. */
.ph-bv__head .ph-bv__title {
  margin: 0;
}

.ph-bv__title {
  margin: 0 0 var(--ph-space-3, 12px);
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-xl, 22px);
}

.ph-bv__title:focus-visible,
.ph-bv__new:focus-visible,
.ph-bv__draft:focus-visible,
.ph-bv__subject:focus-visible,
.ph-bv__back:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-bv__draft {
  color: var(--ph-color-primary, var(--color-primary-element));
  font-weight: 600;
}

.ph-bv__new {
  display: inline-flex;
  align-items: center;
  min-height: 36px;
  padding: 0 var(--ph-space-4, 16px);
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-primary, var(--color-primary-element));
  color: var(--ph-color-primary-contrast, var(--color-primary-element-text));
  font-weight: 600;
  text-decoration: none;
}

.ph-bv__muted {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-bv__list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ph-bv__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: var(--ph-space-3, 12px) 0;
  border-top: 1px solid var(--ph-color-border, var(--color-border));
}

.ph-bv__subject,
.ph-bv__back {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  color: var(--ph-color-link, var(--color-primary-element));
  font-weight: 600;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.ph-bv__subject:hover,
.ph-bv__back:hover {
  text-decoration: underline;
}

.ph-bv__meta {
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-bv__more {
  display: flex;
  align-items: center;
  gap: var(--ph-space-3, 12px);
  padding: var(--ph-space-4, 16px) 0;
}

.ph-bv__morebtn {
  min-height: 36px;
  padding: 0 var(--ph-space-4, 16px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-pill, 999px);
  background: transparent;
  color: inherit;
  font-weight: 600;
  cursor: pointer;
}

.ph-bv__morebtn:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-bv__excerpt {
  overflow-wrap: anywhere;
}
</style>
