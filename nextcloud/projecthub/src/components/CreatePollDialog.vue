<script setup>
// Create a native Talk poll in this project's chat room. The room token is the
// project scope: Talk itself posts the poll into the chat and handles voting.
import { computed, nextTick, ref } from 'vue'
import { useFocusTrap } from '../lib/useFocusTrap.js'
import { createChatPoll } from '../lib/crosslinks.js'

const props = defineProps({
  token: { type: String, required: true },
  talkUrl: { type: String, default: '' },
})
const emit = defineEmits(['close', 'created'])

const MIN_OPTIONS = 2
const MAX_OPTIONS = 20

const question = ref('')
const options = ref(['', ''])
const multiple = ref(false)
const hideResults = ref(false)
const busy = ref(false)
const errorMsg = ref('')
const posted = ref(false)

const root = ref(null)
const heading = ref(null)
let downOnScrim = false

const cleanOptions = computed(() => options.value.map((o) => o.trim()).filter(Boolean))
const hasDuplicates = computed(() => {
  const seen = new Set(cleanOptions.value.map((o) => o.toLowerCase()))
  return seen.size !== cleanOptions.value.length
})
const canSubmit = computed(() =>
  !busy.value && question.value.trim() !== '' && cleanOptions.value.length >= MIN_OPTIONS && !hasDuplicates.value,
)
const hint = computed(() => (hasDuplicates.value ? 'Each option must be different.' : ''))

async function addOption() {
  if (options.value.length >= MAX_OPTIONS) return
  options.value = [...options.value, '']
  await nextTick()
  const inputs = root.value?.querySelectorAll('.ph-cpd__option input')
  inputs?.[inputs.length - 1]?.focus()
}
function removeOption(i) {
  if (options.value.length <= MIN_OPTIONS) return
  options.value = options.value.filter((_, j) => j !== i)
}

function reasonFor(e) {
  const status = e?.response?.status
  if (status === 403 || status === 404) return 'You are not a member of this project’s chat, so you cannot post a poll there.'
  if (status === 400) return 'Talk could not create this poll. Check the question and options and try again.'
  return 'Could not create the poll. Try again.'
}

async function submit() {
  if (!canSubmit.value) return
  busy.value = true
  errorMsg.value = ''
  try {
    await createChatPoll(props.token, {
      question: question.value.trim(),
      options: cleanOptions.value,
      multiple: multiple.value,
      hideResults: hideResults.value,
    })
    posted.value = true
    emit('created')
  } catch (e) {
    errorMsg.value = reasonFor(e)
  } finally {
    busy.value = false
  }
}

function reset() {
  question.value = ''
  options.value = ['', '']
  multiple.value = false
  hideResults.value = false
  posted.value = false
  nextTick(() => root.value?.querySelector('#ph-cpd-question')?.focus())
}

// Tab wrap, Escape and focus return live in useFocusTrap. Escape does nothing while the
// poll is being posted.
useFocusTrap(root, {
  onEscape: () => { if (!busy.value) emit('close') },
  initialFocus: heading,
})
function scrimDown(e) { downOnScrim = e.target === e.currentTarget }
function scrimClick(e) {
  if (downOnScrim && e.target === e.currentTarget) emit('close')
  downOnScrim = false
}

</script>

<template>
  <div ref="root" class="ph-cpd__scrim" @mousedown="scrimDown" @click="scrimClick">
    <div class="ph-cpd" role="dialog" aria-modal="true" aria-labelledby="ph-cpd-title" :aria-busy="busy ? 'true' : 'false'">
      <h3 id="ph-cpd-title" ref="heading" class="ph-cpd__title" tabindex="-1">Create Poll</h3>

      <template v-if="posted">
        <p class="ph-cpd__success" role="status">Poll posted to the project chat. Members can vote in Talk.</p>
        <div class="ph-cpd__actions">
          <button type="button" class="ph-cpd__btn" @click="reset">Create another</button>
          <a v-if="talkUrl" class="ph-cpd__btn ph-cpd__btn--primary" :href="talkUrl">Open in Talk</a>
          <button v-else type="button" class="ph-cpd__btn ph-cpd__btn--primary" @click="emit('close')">Done</button>
        </div>
      </template>

      <form v-else class="ph-cpd__form" @submit.prevent="submit">
        <p class="ph-cpd__muted">The poll is posted in this project’s Talk chat, where members vote.</p>

        <label class="ph-cpd__label" for="ph-cpd-question">Question</label>
        <input
          id="ph-cpd-question"
          v-model="question"
          class="ph-cpd__input"
          type="text"
          maxlength="2000"
          autocomplete="off"
          placeholder="What should we decide?"
        />

        <fieldset class="ph-cpd__fieldset">
          <legend class="ph-cpd__label">Options</legend>
          <ol class="ph-cpd__options">
            <li v-for="(_, i) in options" :key="i" class="ph-cpd__option">
              <input
                v-model="options[i]"
                class="ph-cpd__input"
                type="text"
                maxlength="500"
                autocomplete="off"
                :aria-label="`Option ${i + 1}`"
                :placeholder="`Option ${i + 1}`"
              />
              <button
                v-if="options.length > MIN_OPTIONS"
                type="button"
                class="ph-cpd__remove"
                :aria-label="`Remove option ${i + 1}`"
                @click="removeOption(i)"
              ><span aria-hidden="true">×</span></button>
            </li>
          </ol>
          <button v-if="options.length < MAX_OPTIONS" type="button" class="ph-cpd__btn ph-cpd__add" @click="addOption">Add option</button>
          <p v-if="hint" class="ph-cpd__error" role="alert">{{ hint }}</p>
        </fieldset>

        <label class="ph-cpd__check">
          <input v-model="multiple" type="checkbox" />
          <span>Allow multiple choices</span>
        </label>
        <label class="ph-cpd__check">
          <input v-model="hideResults" type="checkbox" />
          <span>Hide results until the poll is closed</span>
        </label>

        <p v-if="errorMsg" class="ph-cpd__error" role="alert">{{ errorMsg }}</p>

        <div class="ph-cpd__actions">
          <button type="button" class="ph-cpd__btn" @click="emit('close')">Cancel</button>
          <button type="submit" class="ph-cpd__btn ph-cpd__btn--primary" :disabled="!canSubmit">
            {{ busy ? 'Posting…' : 'Post poll' }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.ph-cpd__scrim {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--ph-space-4, 16px);
  background: rgba(0, 0, 0, 0.5);
}

.ph-cpd {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-3, 12px);
  width: 100%;
  max-width: 480px;
  max-height: 90vh;
  overflow-y: auto;
  padding: var(--ph-space-5, 20px);
  border-radius: var(--ph-radius-lg, var(--border-radius-large, 12px));
  border: 1px solid var(--ph-color-border, var(--color-border));
  background: var(--ph-color-surface-raised, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  box-shadow: var(--ph-shadow-card, none);
  font-family: var(--ph-font-body, var(--font-face));
  font-size: var(--ph-text-md, 15px);
}

.ph-cpd__form {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-3, 12px);
  margin: 0;
}

.ph-cpd__title {
  margin: 0;
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-lg, 16px);
  font-weight: 700;
  line-height: 1.25;
}

.ph-cpd__title:focus {
  outline: none;
}

.ph-cpd__label {
  margin: 0;
  padding: 0;
  font-size: var(--ph-text-sm, 14px);
  font-weight: 600;
}

.ph-cpd__muted {
  margin: 0;
  font-size: var(--ph-text-sm, 14px);
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
}

.ph-cpd__input {
  box-sizing: border-box;
  width: 100%;
  min-height: 40px;
  padding: 0 var(--ph-space-3, 12px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-md, var(--border-radius, 8px));
  background: var(--ph-color-surface, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
}

.ph-cpd__fieldset {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}

.ph-cpd__options {
  display: flex;
  flex-direction: column;
  gap: var(--ph-space-2, 8px);
  margin: 0;
  padding: 0;
  list-style: none;
}

.ph-cpd__option {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
}

.ph-cpd__remove {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--ph-color-text-muted, var(--color-text-maxcontrast));
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.ph-cpd__add {
  align-self: flex-start;
}

.ph-cpd__check {
  display: flex;
  align-items: center;
  gap: var(--ph-space-2, 8px);
  min-height: 36px;
  font-size: var(--ph-text-sm, 14px);
  cursor: pointer;
}

.ph-cpd__error {
  margin: 0;
  color: var(--ph-color-error, var(--color-error));
  font-size: var(--ph-text-sm, 14px);
}

.ph-cpd__success {
  margin: 0;
  color: var(--ph-color-success, var(--color-success));
  font-size: var(--ph-text-sm, 14px);
}

.ph-cpd__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--ph-space-2, 8px);
}

.ph-cpd__btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 var(--ph-space-4, 16px);
  border: 1px solid var(--ph-color-border, var(--color-border));
  border-radius: var(--ph-radius-pill, 999px);
  background: var(--ph-color-surface-raised, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  font: inherit;
  font-size: var(--ph-text-sm, 14px);
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}

.ph-cpd__btn--primary {
  background: var(--ph-color-primary, var(--color-primary-element));
  border-color: var(--ph-color-primary, var(--color-primary-element));
  color: var(--ph-color-on-primary, var(--color-primary-element-text, #fff));
}

.ph-cpd__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ph-cpd__btn:focus-visible,
.ph-cpd__input:focus-visible,
.ph-cpd__remove:focus-visible,
.ph-cpd__check input:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element));
  outline-offset: 2px;
}

@media (max-width: 599px) {
  .ph-cpd__actions .ph-cpd__btn {
    flex: 1 1 0;
    min-height: 44px;
  }
}
</style>
