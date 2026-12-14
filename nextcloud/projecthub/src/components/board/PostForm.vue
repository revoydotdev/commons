<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createPost, fetchDraft, fetchNotifyOptions, saveDraft } from '../../api.js'

const props = defineProps({ projectId: { type: Number, required: true } })
const emit = defineEmits(['created', 'cancel'])

const subject = ref('')
const message = ref('')
const busy = ref(false)
const error = ref('')

// "Notify" control (spec project-notifications §5.6). null until loaded; the
// control is left out entirely if the options cannot be loaded.
const options = ref(null)
const audience = ref('active') // 'active' (all active members) | 'specific' (picked members only)
const picked = ref([])
const pickerOpen = ref(false)
const filter = ref('')

const MESSAGES = {
  subject_required: 'Add a subject.',
  subject_too_long: 'The subject is too long.',
  message_too_long: 'The message is too long.',
  not_in_project_group: 'Only members of the project group can post.',
  board_unavailable: 'The Message Board is not available right now.',
  notify_not_member: 'Someone you picked is no longer in this group. Remove them and try again.',
  notify_everyone_forbidden: 'Only chairs and admins can email everyone in the group.',
  notify_bad_audience: 'Choose who to email.',
  notify_too_many: 'Too many people picked.',
}

const nameOf = (uid) => options.value?.members.find((m) => m.uid === uid)?.displayName || uid

const matches = computed(() => {
  const q = filter.value.trim().toLowerCase()
  const all = options.value?.members || []
  return q === '' ? all : all.filter((m) => m.displayName.toLowerCase().includes(q) || m.uid.toLowerCase().includes(q))
})

function unpick(uid) {
  picked.value = picked.value.filter((u) => u !== uid)
}

// Draft (one per person per group, kept on the server): restored on open, saved a moment
// after each change, removed by the server when the post goes out.
const draftState = ref('') // '' | 'saving' | 'saved' | 'error'
const draftReady = ref(false)
let draftTimer = null
let posted = false
let posting = false // a post request is in flight: no draft write may start (or land after) it
let saveChain = Promise.resolve() // draft writes run one at a time, so a late one cannot overwrite a newer one

function persistDraft() {
  clearTimeout(draftTimer)
  draftTimer = null
  if (posted || posting) return saveChain
  const body = { subject: subject.value, message: message.value, audience: audience.value, picked: [...picked.value] }
  draftState.value = 'saving'
  saveChain = saveChain.then(async () => {
    if (posted || posting) return
    try {
      await saveDraft(props.projectId, body)
      draftState.value = body.subject.trim() || body.message.trim() ? 'saved' : ''
    } catch {
      draftState.value = 'error'
    }
  })
  return saveChain
}

watch([subject, message, audience, picked], () => {
  if (!draftReady.value || posted) return
  clearTimeout(draftTimer)
  draftTimer = setTimeout(persistDraft, 1200)
}, { deep: true })

async function discardDraft() {
  subject.value = ''
  message.value = ''
  picked.value = []
  audience.value = 'active'
  await persistDraft()
}

function cancel() {
  if (draftTimer) persistDraft()
  emit('cancel')
}

onBeforeUnmount(() => {
  if (draftTimer) persistDraft()
})

onMounted(async () => {
  const [opts, draft] = await Promise.allSettled([fetchNotifyOptions(props.projectId), fetchDraft(props.projectId)])
  options.value = opts.status === 'fulfilled' ? opts.value : null
  const d = draft.status === 'fulfilled' ? draft.value : null
  if (draft.status !== 'fulfilled') {
    // Could not read the stored draft: do not autosave over it with a blank form.
    draftState.value = 'error'
    return
  }
  if (d) {
    subject.value = d.subject || ''
    message.value = d.message || ''
    audience.value = d.audience === 'specific' ? 'specific' : 'active'
    // Drop picks who have left the group, but only when the member list loaded; without it
    // every pick would look "gone" and the next autosave would erase them.
    const known = options.value ? new Set((options.value.members || []).map((m) => m.uid)) : null
    picked.value = (d.picked || []).filter((u) => !known || known.has(u))
    draftState.value = 'saved'
  }
  draftReady.value = true
})

async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  // Stop the autosave and let any write already in flight land first, so none can arrive
  // after the server has deleted the draft for this post.
  clearTimeout(draftTimer)
  draftTimer = null
  await saveChain
  posting = true
  const specific = audience.value === 'specific'
  try {
    const res = await createPost(props.projectId, {
      subject: subject.value,
      message: message.value,
      notifyUids: options.value && specific ? picked.value : [],
      notifyEveryone: false,
      // Without the options (load failed) leave the audience to the server's default.
      ...(options.value ? { audience: audience.value } : {}),
    })
    posted = true
    clearTimeout(draftTimer)
    emit('created', res.post)
  } catch (e) {
    error.value = MESSAGES[e?.response?.data?.error] || 'Could not post. Please try again.'
    posting = false
    persistDraft() // the post failed: keep what was typed since the last save
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="ph-post-form" @submit.prevent="submit">
    <label class="ph-post-form__label" for="ph-post-subject">Subject</label>
    <input id="ph-post-subject" v-model="subject" class="ph-post-form__input" type="text" maxlength="512" required autocomplete="off" />
    <label class="ph-post-form__label" for="ph-post-message">Message</label>
    <textarea id="ph-post-message" v-model="message" class="ph-post-form__input" rows="8" maxlength="20000" />

    <fieldset v-if="options" class="ph-post-form__notify">
      <legend class="ph-post-form__label">Email this post to</legend>
      <label class="ph-post-form__choice">
        <input v-model="audience" type="radio" name="ph-post-audience" value="active" />
        All Active Members ({{ options.activeCount ?? 0 }})
      </label>
      <label class="ph-post-form__choice">
        <input v-model="audience" type="radio" name="ph-post-audience" value="specific" @change="pickerOpen = true" />
        Specific members only
      </label>

      <template v-if="audience === 'specific'">
        <ul v-if="picked.length" class="ph-post-form__picked" aria-label="Also emailed">
          <li v-for="uid in picked" :key="uid" class="ph-post-form__chip">
            {{ nameOf(uid) }}
            <button type="button" class="ph-post-form__chip-remove" :aria-label="`Remove ${nameOf(uid)}`" @click="unpick(uid)">×</button>
          </li>
        </ul>
        <button
          v-if="options.members.length"
          type="button"
          class="ph-post-form__link"
          :aria-expanded="pickerOpen ? 'true' : 'false'"
          aria-controls="ph-post-picker"
          @click="pickerOpen = !pickerOpen">
          {{ pickerOpen ? 'Done choosing' : '+ Choose members' }}
        </button>
        <div v-if="pickerOpen" id="ph-post-picker" class="ph-post-form__picker">
          <input v-model="filter" class="ph-post-form__input" type="search" placeholder="Find a member" aria-label="Find a member" autocomplete="off" />
          <ul class="ph-post-form__people">
            <li v-for="m in matches" :key="m.uid">
              <label class="ph-post-form__choice">
                <input v-model="picked" type="checkbox" :value="m.uid" />
                {{ m.displayName }}
              </label>
            </li>
            <li v-if="!matches.length" class="ph-post-form__hint">No member matches.</li>
          </ul>
        </div>
      </template>
      <p class="ph-post-form__hint">
        Everyone in the group can read it on the board.
      </p>
    </fieldset>
    <p v-else class="ph-post-form__hint">Project members get a notification.</p>

    <p v-if="error" class="ph-post-form__error" role="alert">{{ error }}</p>
    <div class="ph-post-form__actions">
      <button type="submit" class="ph-post-form__btn ph-post-form__btn--primary" :disabled="busy">{{ busy ? 'Posting…' : 'Post' }}</button>
      <button type="button" class="ph-post-form__btn" @click="cancel">Cancel</button>
      <span class="ph-post-form__draft" role="status" aria-live="polite">
        <template v-if="draftState === 'saving'">Saving draft…</template>
        <template v-else-if="draftState === 'saved'">Draft saved</template>
        <template v-else-if="draftState === 'error'">Draft not saved</template>
      </span>
      <button v-if="draftState === 'saved'" type="button" class="ph-post-form__link" @click="discardDraft">Discard draft</button>
    </div>
  </form>
</template>

<style scoped>
.ph-post-form {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  max-width: 720px;
}

.ph-post-form__label {
  font-weight: 700;
}

.ph-post-form__input {
  width: 100%;
  box-sizing: border-box;
  padding: var(--ph-space-2, 8px) var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border-dark));
  border-radius: var(--ph-radius-md, 8px);
  background: var(--ph-color-surface, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
}

.ph-post-form__notify {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  margin: var(--ph-space-2, 8px) 0 0;
  padding: var(--ph-space-3, 12px) var(--ph-space-4, 16px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, 8px);
}

.ph-post-form__notify legend {
  padding: 0 var(--ph-space-1, 4px);
}

.ph-post-form__choice {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  min-height: 32px;
  cursor: pointer;
}

.ph-post-form__picked,
.ph-post-form__people {
  list-style: none;
  margin: 0;
  padding: 0;
}

.ph-post-form__picked {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ph-space-2, 8px);
}

.ph-post-form__chip {
  display: inline-flex;
  align-items: center;
  gap: var(--ph-space-1, 4px);
  padding: 2px var(--ph-space-1, 4px) 2px var(--ph-space-3, 12px);
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-primary-soft, var(--color-primary-element-light));
  color: var(--ph-color-text, var(--color-main-text));
  font-size: var(--ph-text-sm, 14px);
}

.ph-post-form__chip-remove {
  min-width: 28px;
  min-height: 28px;
  border: 0;
  border-radius: var(--ph-radius-pill, 999px);
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.ph-post-form__link {
  align-self: flex-start;
  min-height: 32px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ph-color-link, var(--color-primary-element));
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.ph-post-form__picker {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
}

.ph-post-form__people {
  max-height: 240px;
  overflow-y: auto;
}

.ph-post-form__hint {
  margin: 0;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-sm, 14px);
}

.ph-post-form__error {
  margin: 0;
  color: var(--ph-color-error, var(--color-error));
}

.ph-post-form__draft {
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: var(--ph-text-sm, 14px);
}

.ph-post-form__actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ph-space-2, 8px);
}

.ph-post-form__btn {
  min-height: 36px;
  padding: 0 var(--ph-space-4, 16px);
  border-radius: var(--ph-radius-pill, 999px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  background: transparent;
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
  cursor: pointer;
}

.ph-post-form__btn--primary {
  background: var(--ph-color-primary, var(--color-primary-element));
  border-color: transparent;
  color: var(--ph-color-primary-contrast, var(--color-primary-element-text));
  font-weight: 600;
}

.ph-post-form__btn:focus-visible,
.ph-post-form__input:focus-visible,
.ph-post-form__link:focus-visible,
.ph-post-form__chip-remove:focus-visible,
.ph-post-form__choice input:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}
</style>
