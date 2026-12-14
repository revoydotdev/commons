<script setup>
// One post with its comments and a comment form. Post and comment bodies are
// markdown (imported from Basecamp). They are rendered by NcRichText, which
// parses markdown without passing raw HTML through, so there is no v-html here.
import { defineAsyncComponent, nextTick, onActivated, onMounted, ref } from 'vue'
import { createComment, deletePost, fetchPost } from '../../api.js'
import { relativeTime } from '../../lib/format.js'

// NcRichText brings the markdown stack (micromark, rehype); only a single post needs it,
// so it is its own chunk instead of part of the Message Board list.
const NcRichText = defineAsyncComponent(() => import('@nextcloud/vue/components/NcRichText'))

const props = defineProps({
  projectId: { type: Number, required: true },
  postId: { type: Number, required: true },
  locale: { type: String, default: undefined },
})
const emit = defineEmits(['back', 'changed'])

const state = ref('loading')
const post = ref(null)
const comments = ref([])
const text = ref('')
const busy = ref(false)
const error = ref('')
const heading = ref(null)

let seq = 0
async function load({ background = false } = {}) {
  const mine = ++seq
  try {
    const res = await fetchPost(props.projectId, props.postId)
    if (mine !== seq) return
    post.value = res.post
    comments.value = res.comments
    state.value = 'ready'
  } catch (e) {
    if (mine !== seq) return
    if (background && state.value === 'ready') return
    state.value = e?.response?.status === 404 ? 'missing' : 'error'
  }
  if (background) return
  await nextTick()
  heading.value?.focus()
}

// Re-activation under KeepAlive refreshes quietly; the first activation is the mount.
let activatedOnce = false
onActivated(() => {
  if (!activatedOnce) { activatedOnce = true; return }
  load({ background: true })
})

async function addComment() {
  if (busy.value || !text.value.trim()) return
  busy.value = true
  error.value = ''
  try {
    const res = await createComment(props.projectId, props.postId, text.value)
    comments.value.push(res.comment)
    text.value = ''
    emit('changed')
  } catch (e) {
    const code = e?.response?.data?.error
    error.value = code === 'text_too_long' ? 'That comment is too long (1000 characters at most).' : 'Could not post the comment. Please try again.'
  } finally {
    busy.value = false
  }
}

async function remove() {
  if (!window.confirm('Delete this post and its comments?')) return
  try {
    await deletePost(props.projectId, props.postId)
    emit('changed')
    emit('back')
  } catch (e) {
    error.value = 'Could not delete the post.'
  }
}

onMounted(load)
const when = (ts) => relativeTime(ts, Date.now(), props.locale)
</script>

<template>
  <article class="ph-post" aria-live="polite">
    <p v-if="state === 'loading'" class="ph-post__muted">Loading…</p>
    <p v-else-if="state === 'missing'" class="ph-post__muted" role="status">This post does not exist or you cannot see it.</p>
    <p v-else-if="state === 'error'" class="ph-post__muted" role="status">Couldn't load this post.</p>
    <template v-else>
      <h2 ref="heading" class="ph-post__title" tabindex="-1">{{ post.subject }}</h2>
      <p class="ph-post__meta">{{ post.author.displayName }} · {{ when(post.ts) }}</p>
      <div class="ph-post__body"><NcRichText :text="post.body || ''" :use-markdown="true" :autolink="true" :reference-limit="0" /></div>
      <button v-if="post.canDelete" type="button" class="ph-post__link" @click="remove">Delete post</button>

      <section class="ph-post__comments" aria-labelledby="ph-post-comments">
        <h3 id="ph-post-comments" class="ph-post__subtitle">Comments ({{ comments.length }})</h3>
        <ul v-if="comments.length" class="ph-post__list">
          <li v-for="c in comments" :key="c.id" class="ph-post__comment">
            <p class="ph-post__meta"><strong>{{ c.author.displayName }}</strong> · {{ when(c.ts) }}</p>
            <div class="ph-post__body"><NcRichText :text="c.text || ''" :use-markdown="true" :autolink="true" :reference-limit="0" /></div>
          </li>
        </ul>
        <p v-else class="ph-post__muted">No comments yet.</p>
        <form v-if="post.commentsAllowed" class="ph-post__form" @submit.prevent="addComment">
          <label class="ph-post__label" for="ph-comment-text">Add a comment</label>
          <textarea id="ph-comment-text" v-model="text" class="ph-post__input" rows="3" maxlength="1000" />
          <p v-if="error" class="ph-post__error" role="alert">{{ error }}</p>
          <button type="submit" class="ph-post__btn" :disabled="busy || !text.trim()">{{ busy ? 'Posting…' : 'Comment' }}</button>
        </form>
      </section>
    </template>
  </article>
</template>

<style scoped>
.ph-post {
  max-width: 760px;
  color: var(--ph-color-text, var(--color-main-text));
}

.ph-post__title {
  margin: 0 0 var(--ph-space-1, 4px);
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-xl, 22px);
  overflow-wrap: anywhere;
}

.ph-post__title:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-post__meta,
.ph-post__muted {
  margin: 0 0 var(--ph-space-2, 8px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-sm, 14px);
}

.ph-post__body {
  overflow-wrap: anywhere;
  margin-bottom: var(--ph-space-3, 12px);
  color: var(--ph-color-text, var(--color-main-text));
  line-height: 1.5;
}

/* Markdown content inside NcRichText. Sized with the --ph-* tokens. */
.ph-post__body :deep(p) {
  margin: 0 0 var(--ph-space-2, 8px);
}

.ph-post__body :deep(h1),
.ph-post__body :deep(h2),
.ph-post__body :deep(h3),
.ph-post__body :deep(h4),
.ph-post__body :deep(h5),
.ph-post__body :deep(h6) {
  margin: var(--ph-space-3, 12px) 0 var(--ph-space-2, 8px);
  font-family: var(--ph-font-display, var(--font-face));
  line-height: 1.3;
}

.ph-post__body :deep(h1) { font-size: var(--ph-text-xl, 22px); }
.ph-post__body :deep(h2) { font-size: var(--ph-text-lg, 18px); }
.ph-post__body :deep(h3) { font-size: var(--ph-text-md, 16px); }
.ph-post__body :deep(h4),
.ph-post__body :deep(h5),
.ph-post__body :deep(h6) { font-size: var(--ph-text-sm, 14px); }

.ph-post__body :deep(ul),
.ph-post__body :deep(ol) {
  margin: 0 0 var(--ph-space-2, 8px);
  padding-inline-start: var(--ph-space-5, 20px);
}

.ph-post__body :deep(blockquote) {
  margin: 0 0 var(--ph-space-2, 8px);
  padding-inline-start: var(--ph-space-3, 12px);
  border-inline-start: 3px solid var(--ph-color-border, var(--color-border-dark));
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-post__body :deep(code),
.ph-post__body :deep(pre) {
  font-family: var(--font-face-mono, monospace);
  font-size: var(--ph-text-sm, 14px);
  background: var(--ph-color-surface-alt, var(--color-background-dark));
  border-radius: var(--ph-radius-sm, 4px);
}

.ph-post__body :deep(code) {
  padding: 0 4px;
}

.ph-post__body :deep(pre) {
  margin: 0 0 var(--ph-space-2, 8px);
  padding: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
  overflow-x: auto;
  white-space: pre;
}

.ph-post__body :deep(img) {
  max-width: 100%;
  height: auto;
}

.ph-post__body :deep(a) {
  color: var(--ph-color-link, var(--color-primary-element));
  overflow-wrap: anywhere;
}

.ph-post__subtitle {
  margin: var(--ph-space-5, 20px) 0 var(--ph-space-2, 8px);
  font-size: var(--ph-text-md, 16px);
}

.ph-post__list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ph-post__comment {
  padding: var(--ph-space-2, 8px) 0;
  border-top: 1px solid var(--ph-color-border, var(--color-border));
}

.ph-post__form {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  margin-top: var(--ph-space-3, 12px);
}

.ph-post__label {
  font-weight: 700;
}

.ph-post__input {
  width: 100%;
  box-sizing: border-box;
  padding: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border-dark));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
}

.ph-post__error {
  margin: 0;
  color: var(--ph-color-error, var(--color-error));
}

.ph-post__btn {
  align-self: flex-start;
  min-height: 36px;
  padding: 0 var(--ph-space-4, 16px);
  border: 0;
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-primary, var(--color-primary-element));
  color: var(--ph-color-primary-contrast, var(--color-primary-element-text));
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.ph-post__btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.ph-post__link {
  border: 0;
  background: none;
  padding: 0;
  color: var(--ph-color-error, var(--color-error));
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}

.ph-post__btn:focus-visible,
.ph-post__link:focus-visible,
.ph-post__input:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}
</style>
