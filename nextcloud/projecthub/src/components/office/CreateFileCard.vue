<script setup>
// "Create New File" card on the project front page: one colour-coded row per creatable
// type. Picking a row asks for a name, creates the file in the project's shared folder
// and opens it.
import { nextTick, ref } from 'vue'
import PhIcon from '../PhIcon.vue'
import { OFFICE_TYPES, createDocument, errorMessage } from './officeApi.js'

const props = defineProps({
  projectId: { type: Number, required: true },
  // Injected so tests don't navigate.
  open: { type: Function, default: (url) => window.location.assign(url) },
})
const emit = defineEmits(['created'])

const picked = ref(null)
const name = ref('')
const busy = ref(false)
const error = ref('')
const input = ref(null)

async function pick(t) {
  picked.value = t
  name.value = t.defaultName
  error.value = ''
  await nextTick()
  input.value?.focus()
  input.value?.select()
}

function cancel() {
  picked.value = null
  error.value = ''
}

async function submit() {
  if (!picked.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const doc = await createDocument(props.projectId, picked.value.type, name.value)
    emit('created', doc)
    props.open(doc.url, doc)
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="ph-create" aria-labelledby="ph-create-title" @keydown.esc="cancel">
    <div class="ph-create__head">
      <span class="ph-create__icon" aria-hidden="true"><PhIcon name="document" :size="22" /></span>
      <h3 id="ph-create-title" class="ph-create__title">Create New File</h3>
    </div>
    <ul class="ph-create__list">
      <li v-for="t in OFFICE_TYPES" :key="t.type">
        <button
          type="button"
          class="ph-create__tile"
          :class="'ph-create__tile--' + t.tone"
          :data-type="t.type"
          :aria-pressed="picked && picked.type === t.type ? 'true' : 'false'"
          @click="pick(t)"
        >
          <span class="ph-create__chip" aria-hidden="true"><PhIcon :name="t.icon" :size="18" /></span>
          <span class="ph-create__label">{{ t.label }}</span>
        </button>
      </li>
    </ul>
    <form v-if="picked" class="ph-create__form" @submit.prevent="submit">
      <label class="ph-create__sr" for="ph-create-name">Name for the new {{ picked.label.toLowerCase() }}</label>
      <input id="ph-create-name" ref="input" v-model="name" class="ph-create__input" type="text" maxlength="100" :disabled="busy" />
      <button type="submit" class="ph-create__btn ph-create__btn--primary" :disabled="busy">{{ busy ? 'Creating' : 'Create' }}</button>
      <button type="button" class="ph-create__btn" :disabled="busy" @click="cancel">Cancel</button>
    </form>
    <p v-if="error" class="ph-create__error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
/* Same frame as ToolCard so it sits in the front-page grid as a peer. */
.ph-create {
  display: flex; flex-direction: column; gap: var(--ph-space-2, 8px);
  height: 100%; min-height: 176px; box-sizing: border-box;
  padding: var(--ph-space-3, 12px) var(--ph-space-4, 16px) var(--ph-space-4, 16px);
  border-radius: var(--ph-radius-lg, var(--border-radius-large, 12px));
  border: 1px solid var(--ph-color-border, var(--color-border));
  background: var(--ph-color-surface-raised, var(--color-main-background)); box-shadow: var(--ph-shadow-card, none);
  color: var(--ph-color-text, var(--color-main-text)); font-family: var(--ph-font-body, var(--font-face));
}
.ph-create__head { display: flex; align-items: center; gap: var(--ph-space-2, 8px); min-height: 44px; }
.ph-create__icon { display: inline-flex; flex: none; color: var(--ph-color-link, var(--color-primary-element)); }
.ph-create__title {
  margin: 0; font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-lg, 16px); font-weight: 700; line-height: 1.25;
}
.ph-create__list {
  display: grid; gap: 2px; margin: 0; padding: 0; list-style: none;
  grid-template-columns: repeat(auto-fill, minmax(min(160px, 100%), 1fr));
}
.ph-create__tile {
  --tone: var(--ph-color-primary, var(--color-primary-element));
  display: flex; align-items: center; gap: var(--ph-space-2, 8px);
  width: 100%; min-height: 44px; padding: var(--ph-space-1, 4px) var(--ph-space-2, 8px);
  border-radius: var(--ph-radius-md, 8px); border: 1px solid transparent;
  background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer;
}
.ph-create__tile--doc { --tone: var(--ph-ft-doc); }
.ph-create__tile--sheet { --tone: var(--ph-ft-sheet); }
.ph-create__tile--slides { --tone: var(--ph-ft-slides); }
.ph-create__tile--draw { --tone: var(--ph-ft-draw); }
.ph-create__tile--md { --tone: var(--ph-ft-md); }
.ph-create__tile--txt { --tone: var(--ph-ft-txt); }
.ph-create__tile:hover { background: color-mix(in srgb, var(--tone) 8%, transparent); }
.ph-create__tile[aria-pressed='true'] { border-color: var(--tone); background: color-mix(in srgb, var(--tone) 8%, transparent); }
.ph-create__chip {
  display: inline-flex; flex: none; align-items: center; justify-content: center; width: 32px; height: 32px;
  border-radius: var(--ph-radius-md, 8px); color: var(--tone); --ph-icon-color: var(--tone);
  background: color-mix(in srgb, var(--tone) 14%, transparent);
}
.ph-create__label { font-size: var(--ph-text-sm, 14px); font-weight: 600; overflow-wrap: anywhere; }
.ph-create__form { display: flex; flex-wrap: wrap; gap: var(--ph-space-2, 8px); margin-top: var(--ph-space-1, 4px); }
.ph-create__input { flex: 1 1 160px; min-width: 0; min-height: 36px; padding: 0 var(--ph-space-2, 8px); font: inherit; }
.ph-create__btn {
  min-height: 36px; padding: 0 var(--ph-space-3, 12px); cursor: pointer; font: inherit; color: inherit;
  border-radius: var(--ph-radius-md, 8px); border: 1px solid var(--ph-color-border, var(--color-border));
  background: var(--ph-color-surface-raised, var(--color-main-background));
}
.ph-create__btn--primary { background: var(--ph-color-primary, var(--color-primary-element)); color: var(--ph-color-primary-contrast, #fff); border-color: transparent; }
.ph-create__btn:disabled { opacity: 0.6; cursor: default; }
.ph-create__tile:focus-visible, .ph-create__btn:focus-visible, .ph-create__input:focus-visible {
  outline: 2px solid var(--ph-color-primary, var(--color-primary-element)); outline-offset: 2px;
}
.ph-create__sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.ph-create__error { width: 100%; margin: 0; color: var(--color-error-text, var(--ph-color-error)); font-size: 0.9em; }
</style>
