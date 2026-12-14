<script setup>
// Manage groups (global admins): every group by category, rename groups and
// categories, move a group between categories, create and delete categories.
import { computed, reactive, ref } from 'vue'
import NcNoteCard from '@nextcloud/vue/components/NcNoteCard'
import { createCategory, deleteCategory, renameCategory, saveAdminGroup } from './api.js'

const props = defineProps({
  groups: { type: Array, default: () => [] },
  categories: { type: Array, default: () => [] },
})
const emit = defineEmits(['update:categories', 'group-updated'])

const FALLBACK = 'other'
const SYSTEMS = [
  { key: 'collective', label: 'Collective' },
  { key: 'groupfolder', label: 'Files - Folders' },
  { key: 'talk', label: 'Talk' },
  { key: 'deck', label: 'Deck' },
  { key: 'calendar', label: 'Calendar' },
]
const MESSAGES = {
  name_taken: 'Another group already has that name.',
  label_taken: 'Another category already has that name.',
  not_empty: 'Move its groups out before deleting a category.',
  protected: 'This category is the default for unsorted groups and cannot be deleted.',
  forbidden: 'Only global admins can do that.',
  empty_name: 'A name is required.',
  name_too_long: 'Names can be at most 120 characters.',
  name_has_slash: 'Names cannot contain a slash.',
  pin_failed: 'Nothing was renamed: the group\'s linked resources could not be pinned first.',
}

const rows = reactive(props.groups.map((g) => ({ ...g })))
const cats = ref((props.categories.length ? props.categories : [{ key: FALLBACK, label: 'Other groups' }]).map((c) => ({ ...c })))
const editing = ref('')
const draft = ref('')
const newLabel = ref('')
const error = ref('')
const busy = ref(false)
const renameReports = reactive({})

const keys = computed(() => cats.value.map((c) => c.key))
const sections = computed(() =>
  cats.value.map((c) => ({
    ...c,
    items: rows
      .filter((g) => (keys.value.includes(g.category) ? g.category : FALLBACK) === c.key)
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
  })),
)

function validate(raw) {
  const v = String(raw ?? '').trim()
  if (!v) return [v, MESSAGES.empty_name]
  if (v.length > 120) return [v, MESSAGES.name_too_long]
  if (v.includes('/')) return [v, MESSAGES.name_has_slash]
  return [v, '']
}
function describe(e, fallback) {
  const code = e?.response?.data?.error
  return MESSAGES[code] || fallback
}
function setCats(list) {
  cats.value = list.map((c) => ({ ...c }))
  emit('update:categories', cats.value)
}

function startEdit(id, current) {
  editing.value = id
  draft.value = current
  error.value = ''
}
function cancel() {
  editing.value = ''
  draft.value = ''
}

async function run(fn, failure) {
  busy.value = true
  error.value = ''
  try {
    return await fn()
  } catch (e) {
    error.value = describe(e, failure)
    return null
  } finally {
    busy.value = false
  }
}

async function saveGroupName(g) {
  const [name, problem] = validate(draft.value)
  if (problem) {
    error.value = problem
    return
  }
  if (name === g.name) return cancel()
  const res = await run(() => saveAdminGroup(g.id, { name }), `Could not rename ${g.name}.`)
  if (!res) return
  Object.assign(g, res.group)
  emit('group-updated', { ...g })
  if (res.renamed) renameReports[g.id] = res.renamed
  cancel()
}

async function changeCategory(g, category) {
  const prev = g.category
  if (category === prev) return
  g.category = category
  const res = await run(() => saveAdminGroup(g.id, { category }), `Could not move ${g.name}.`)
  if (!res) {
    g.category = prev
    return
  }
  Object.assign(g, res.group)
  emit('group-updated', { ...g })
}

async function addCategory() {
  const [label, problem] = validate(newLabel.value)
  if (problem) {
    error.value = problem
    return
  }
  const res = await run(() => createCategory(label), 'Could not create the category.')
  if (!res) return
  setCats(res.categories)
  newLabel.value = ''
}

async function saveCategoryLabel(c) {
  const [label, problem] = validate(draft.value)
  if (problem) {
    error.value = problem
    return
  }
  if (label === c.label) return cancel()
  const res = await run(() => renameCategory(c.key, label), `Could not rename ${c.label}.`)
  if (!res) return
  setCats(res.categories)
  cancel()
}

async function removeCategory(c) {
  const res = await run(() => deleteCategory(c.key), `Could not delete ${c.label}.`)
  if (res) setCats(res.categories)
}

function statusLines(report) {
  return SYSTEMS.map((s) => ({ ...s, status: report[s.key] || 'skipped' }))
}
function hasFailure(report) {
  return Object.values(report).some((v) => v === 'error')
}
</script>

<template>
  <div class="ph-manage">
    <p class="ph-options__lead">
      Every group, sorted as on the home page. Renaming a group renames its Collective, Files folder, Talk chat,
      Deck board and calendar together.
    </p>
    <NcNoteCard v-if="error" type="error">{{ error }}</NcNoteCard>

    <form class="ph-manage__new" @submit.prevent="addCategory">
      <label for="ph-new-category">New category</label>
      <input id="ph-new-category" v-model="newLabel" type="text" maxlength="120" placeholder="Category name" />
      <button type="submit" class="ph-manage__btn" :disabled="busy">Add category</button>
    </form>

    <section v-for="c in sections" :key="c.key" class="ph-manage__cat" :data-category="c.key">
      <div class="ph-manage__cathead">
        <form v-if="editing === 'c:' + c.key" class="ph-manage__inline" @submit.prevent="saveCategoryLabel(c)">
          <input v-model="draft" type="text" maxlength="120" :aria-label="`Category name for ${c.label}`" />
          <button type="submit" class="ph-manage__btn" :disabled="busy">Save</button>
          <button type="button" class="ph-manage__btn" @click="cancel">Cancel</button>
        </form>
        <template v-else>
          <h2 class="ph-options__cat">{{ c.label }}</h2>
          <button type="button" class="ph-manage__btn" data-action="rename-category" @click="startEdit('c:' + c.key, c.label)">
            Rename<span class="hidden-visually"> category {{ c.label }}</span>
          </button>
          <button
            v-if="!c.items.length && c.key !== 'other'"
            type="button"
            class="ph-manage__btn"
            data-action="delete-category"
            :disabled="busy"
            @click="removeCategory(c)">
            Delete<span class="hidden-visually"> category {{ c.label }}</span>
          </button>
        </template>
      </div>

      <p v-if="!c.items.length" class="ph-options__lead">No groups in this category.</p>
      <ul v-else class="ph-options__list">
        <li v-for="g in c.items" :key="g.id" class="ph-options__row ph-manage__row" :data-group="g.id">
          <form v-if="editing === 'g:' + g.id" class="ph-manage__inline" @submit.prevent="saveGroupName(g)">
            <input v-model="draft" type="text" maxlength="120" :aria-label="`New name for ${g.name}`" />
            <button type="submit" class="ph-manage__btn" :disabled="busy">Save</button>
            <button type="button" class="ph-manage__btn" @click="cancel">Cancel</button>
          </form>
          <span v-else class="ph-options__name">
            {{ g.name }}
            <span v-if="g.archived" class="ph-options__tag">Archived</span>
          </span>

          <span class="ph-manage__controls">
            <button
              v-if="editing !== 'g:' + g.id"
              type="button"
              class="ph-manage__btn"
              data-action="rename-group"
              @click="startEdit('g:' + g.id, g.name)">
              Rename<span class="hidden-visually"> {{ g.name }}</span>
            </button>
            <label class="hidden-visually" :for="`cat-${g.id}`">Category for {{ g.name }}</label>
            <select :id="`cat-${g.id}`" :value="g.category" :disabled="busy" @change="changeCategory(g, $event.target.value)">
              <option v-for="opt in cats" :key="opt.key" :value="opt.key">{{ opt.label }}</option>
            </select>
          </span>

          <div v-if="renameReports[g.id]" class="ph-manage__report" role="status">
            <p :class="hasFailure(renameReports[g.id]) ? 'ph-options__warn' : 'ph-manage__ok'">
              {{ hasFailure(renameReports[g.id]) ? 'Renamed with problems:' : 'Renamed:' }}
              <span v-for="s in statusLines(renameReports[g.id])" :key="s.key" :data-system="s.key" :data-status="s.status">
                {{ s.label }} {{ s.status }}.
              </span>
            </p>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
