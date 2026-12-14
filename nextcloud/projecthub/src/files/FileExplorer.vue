<script setup>
// Dropbox-style explorer for one project's group folder. Mounted by the shell at
// /p/{id}/files with the project id (and optionally the mount name and uid).
// File operations are WebDAV as the user; only the wiki pages and the mount name
// come from the ProjectHub explorer endpoint.
import { computed, inject, nextTick, onMounted, ref, watch } from 'vue'
import axios from '@nextcloud/axios'
import { generateUrl } from '@nextcloud/router'
import { loadState } from '@nextcloud/initial-state'
import PhIcon from '../components/PhIcon.vue'
import { OFFICE_TYPES, createDocument, errorMessage as officeError } from '../components/office/officeApi.js'
import * as dav from './dav.js'
import * as history from './history.js'
import {
  baseName, crumbs, entryKind, formatSize, hasPreview, joinPath, nameProblem,
  opensInViewer, parentPath, sortEntries, stripLeadingDots, uniqueName, viewEntries,
} from './paths.js'
import { relativeTime } from '../lib/format.js'
import { useFocusTrap } from '../lib/useFocusTrap.js'

const props = defineProps({
  projectId: { type: Number, required: true },
  mount: { type: String, default: '' },
  uid: { type: String, default: '' },
  // Where the browser goes for a file; injected so tests do not navigate.
  navigate: { type: Function, default: (url) => window.location.assign(url) },
  // Opens the (blank) tab a new file is shown in; injected so tests do not open windows.
  openTab: { type: Function, default: () => window.open('', '_blank') },
  initialPath: { type: String, default: '' },
  // Path inside the project folder, from the shell route /p/{id}/files/<rest>.
  rest: { type: String, default: '' },
})

const uid = props.uid || safeState('user')?.uid || ''
const mountName = ref(props.mount)

const phNavigate = inject('phNavigate', null)
const path = ref(props.rest || props.initialPath)
const real = ref([])
const loading = ref(true)
const error = ref('')
const writable = ref(true)
const view = ref(readPref('view', 'list'))
const sortKey = ref(readPref('sort', 'name'))
const sortDir = ref(readPref('dir', 'asc'))
const dialog = ref(null) // {kind, entry?, value?, error?, busy?}
const uploads = ref([]) // {id, name, progress, error, done}
const dragging = ref(false)
const noPreview = ref(new Set())
const picker = ref({ path: '', folders: [], error: '' })
const fileInput = ref(null)
const dialogInput = ref(null)
const dialogRoot = ref(null)
let uploadSeq = 0
let loadSeq = 0
let loadedPath = null
let pickerSeq = 0
const UPLOAD_POOL = 3

// Tab stays in the dialog, Escape closes it (not mid-request) and focus goes back to the button that opened it.
useFocusTrap(dialogRoot, { onEscape: () => { if (!dialog.value?.busy) closeDialog() } })

// ---- session history + undo (see history.js). Only this user's own changes in this tab.
const hist = ref(history.load(uid, props.projectId))
const showHistory = ref(false)
const undoBusy = ref(false)
const undoNotice = ref('')
const pending = computed(() => history.nextUndo(hist.value))
function record(kind, fields) {
  hist.value = [history.makeEntry(kind, fields), ...hist.value].slice(0, history.MAX_ENTRIES)
  history.save(uid, props.projectId, hist.value)
}
async function undoLast() {
  const e = pending.value
  if (!e || undoBusy.value) return
  undoBusy.value = true
  undoNotice.value = ''
  try {
    await history.undo(uid, mountName.value, e)
    e.undone = true
    e.error = ''
    undoNotice.value = 'Undone: ' + history.describe(e)
  } catch (err) {
    e.error = history.isUndoError(err) ? err.message : httpMessage(err, 'undo that')
    undoNotice.value = "Couldn't undo: " + e.error
  } finally {
    hist.value = [...hist.value]
    history.save(uid, props.projectId, hist.value)
    undoBusy.value = false
    await load()
  }
}
function clearHistory() {
  hist.value = []
  history.save(uid, props.projectId, [])
}

function safeState(key) {
  try { return loadState('projecthub', key) } catch { return null }
}
function readPref(k, d) {
  try { return localStorage.getItem('projecthub.files.' + k) || d } catch { return d }
}
function writePref(k, v) {
  try { localStorage.setItem('projecthub.files.' + k, v) } catch { /* private mode */ }
}
watch(view, (v) => writePref('view', v))
watch(sortKey, (v) => writePref('sort', v))
watch(sortDir, (v) => writePref('dir', v))

// Field and direction in one choice, as in the member directory ("Name (A-Z)", "Newest Entry", ...).
const SORT_OPTIONS = [
  { value: 'name-asc', label: 'Name (A-Z)' },
  { value: 'name-desc', label: 'Name (Z-A)' },
  { value: 'modified-desc', label: 'Newest Modified' },
  { value: 'modified-asc', label: 'Oldest Modified' },
  { value: 'size-desc', label: 'Largest First' },
  { value: 'size-asc', label: 'Smallest First' },
]
const sortValue = computed({
  get: () => `${sortKey.value}-${sortDir.value}`,
  set: (v) => { const [k, d] = v.split('-'); sortKey.value = k; sortDir.value = d },
})
const entries = computed(() => sortEntries(viewEntries(path.value, real.value), sortKey.value, sortDir.value))
const trail = computed(() => crumbs(path.value))
const canWrite = computed(() => writable.value)

function httpMessage(e, what = 'do that') {
  const s = e?.response?.status
  if (s === 403) return "You don't have permission to " + what + '.'
  if (s === 404) return 'That item no longer exists. Reload the folder.'
  if (s === 405 || s === 412) return 'An item with that name already exists.'
  if (s === 413 || s === 507) return "There isn't enough space for that."
  if (s === 423) return 'That item is locked by someone else.'
  return `Couldn't ${what}. Try again.`
}

// Only the newest request may write, so a slow listing of folder A cannot land under folder B.
// A reload of the folder already on screen keeps its entries up instead of blanking them.
async function load() {
  const seq = ++loadSeq
  const target = path.value
  if (loadedPath !== target) loading.value = true
  error.value = ''
  try {
    const r = await dav.list(uid, mountName.value, target)
    if (seq !== loadSeq) return
    real.value = r.entries
    loadedPath = target
    if (!r.exists && target !== '') {
      error.value = 'This folder no longer exists.'
    }
    writable.value = r.self?.canCreate ?? false
  } catch (e) {
    if (seq !== loadSeq) return
    real.value = []
    loadedPath = null
    error.value = e?.response?.status === 404 ? 'This project has no shared folder.' : "Couldn't load files. Try again."
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

async function loadMeta() {
  try {
    const r = await axios.get(generateUrl(`/apps/projecthub/p/${props.projectId}/explorer`))
    if (!mountName.value) mountName.value = r.data.mount
  } catch (e) {
    if (!mountName.value) error.value = e?.response?.status === 404 ? 'This project has no shared folder.' : "Couldn't load files. Try again."
  }
}

onMounted(async () => {
  await loadMeta()
  if (mountName.value) await load()
  else loading.value = false
})

function go(p) {
  path.value = p
  load()
  if (phNavigate) phNavigate({ tab: 'files', rest: p })
}
watch(() => props.rest, (r) => {
  if ((r || '') !== path.value) {
    path.value = r || ''
    load()
  }
})

function downloadUrl(e) {
  return dav.fileUrl(uid, mountName.value, e.path)
}
function previewUrl(e) {
  return generateUrl('/core/preview') + `?fileId=${e.fileId}&x=96&y=96&a=true`
}
// Let Nextcloud own the full-screen viewer geometry and its close/back controls.
// Offsetting #viewer to keep the project tabs exposed made PDF controls inert.
function openInViewer(fileId, path) {
  const viewer = window.OCA?.Viewer
  if (viewer?.open) {
    try {
      viewer.open({ path })
      return
    } catch (err) { /* fall through */ }
  }
  props.navigate(generateUrl(`/f/${fileId}`))
}
function open(e) {
  if (e.isDir) return go(e.path)
  if (e.wiki) return props.navigate(e.url)
  if (opensInViewer(e) && e.fileId != null) {
    return openInViewer(e.fileId, '/' + joinPath(mountName.value, e.path))
  }
  props.navigate(downloadUrl(e))
}

// ---- Create New File: same types, icons and order as the project home card. The file is
// created in the folder being shown and opens in its editor in a new tab.
const newFileMenu = ref(false)
const newFileMenuEl = ref(null)
function toggleNewFileMenu() {
  newFileMenu.value = !newFileMenu.value
  if (newFileMenu.value) nextTick(() => newFileMenuEl.value?.querySelector('button')?.focus())
}
function closeNewFileMenu(e) {
  if (!e || !e.currentTarget.contains(e.relatedTarget)) newFileMenu.value = false
}
function pickNewFile(t) {
  newFileMenu.value = false
  openDialog('newfile', null, t)
}
async function submitNewFile(d) {
  // The tab has to be opened inside the click, before anything is awaited, or popup
  // blockers stop it. It is pointed at the editor once the file exists.
  const tab = props.openTab()
  d.busy = true
  try {
    const doc = await createDocument(props.projectId, d.type.type, d.value, path.value)
    record('newfile', { path: joinPath(path.value, doc.name) })
    if (tab && !tab.closed) tab.location.href = doc.url
    else props.navigate(doc.url)
    closeDialog()
    await load()
  } catch (e) {
    if (tab && !tab.closed) tab.close()
    d.error = officeError(e)
  } finally {
    if (dialog.value) dialog.value.busy = false
  }
}

// ---- dialogs: new folder, new file, rename, move, delete
async function openDialog(kind, entry = null, type = null) {
  const value = kind === 'rename' ? entry.name : kind === 'newfolder' ? 'New folder' : kind === 'newfile' ? type.defaultName : ''
  dialog.value = { kind, entry, type, value, error: '', busy: false }
  if (kind === 'move') {
    picker.value = { path: parentPath(entry.path), folders: [], error: '' }
    await pickerGo(parentPath(entry.path))
  }
  await nextTick()
  dialogInput.value?.focus()
  dialogInput.value?.select?.()
}
function closeDialog() { dialog.value = null }

async function submitDialog() {
  const d = dialog.value
  if (!d || d.busy) return
  d.error = ''
  if (d.kind === 'newfile') return submitNewFile(d)
  try {
    d.busy = true
    if (d.kind === 'newfolder') {
      const bad = nameProblem(d.value)
      if (bad) { d.error = bad; return }
      const name = stripLeadingDots(d.value.trim())
      if (name === '') { d.error = 'Enter a name.'; return }
      if (real.value.some((e) => e.name === name)) { d.error = 'An item with that name already exists.'; return }
      await dav.mkdirs(uid, mountName.value, path.value)
      await dav.mkdir(uid, mountName.value, joinPath(path.value, name))
      record('newfolder', { path: joinPath(path.value, name) })
    } else if (d.kind === 'rename') {
      const bad = nameProblem(d.value)
      if (bad) { d.error = bad; return }
      const name = stripLeadingDots(d.value.trim())
      if (name === '') { d.error = 'Enter a name.'; return }
      if (name !== d.entry.name) {
        if (real.value.some((e) => e.name === name)) { d.error = 'An item with that name already exists.'; return }
        await dav.move(uid, mountName.value, d.entry.path, joinPath(parentPath(d.entry.path), name))
        record('rename', { from: d.entry.path, to: joinPath(parentPath(d.entry.path), name), isDir: d.entry.isDir })
      }
    } else if (d.kind === 'move') {
      const dest = picker.value.path
      if (d.entry.isDir && (dest === d.entry.path || dest.startsWith(d.entry.path + '/'))) {
        d.error = "A folder can't be moved into itself."; return
      }
      if (dest === parentPath(d.entry.path)) { closeDialog(); return }
      const taken = (await dav.list(uid, mountName.value, dest)).entries.map((e) => e.name)
      if (taken.includes(d.entry.name)) { d.error = 'An item with that name already exists there.'; return }
      await dav.mkdirs(uid, mountName.value, dest)
      await dav.move(uid, mountName.value, d.entry.path, joinPath(dest, d.entry.name))
      record('move', { from: d.entry.path, to: joinPath(dest, d.entry.name), isDir: d.entry.isDir })
    } else if (d.kind === 'delete') {
      if (d.entry.isDir) {
        const current = await dav.list(uid, mountName.value, d.entry.path)
        if (!current.exists) { d.error = 'That folder no longer exists.'; return }
        if (current.entries.length) { d.error = 'Empty this folder before deleting it.'; return }
      }
      await dav.remove(uid, mountName.value, d.entry.path)
      record('delete', { path: d.entry.path, isDir: d.entry.isDir })
    }
    closeDialog()
    await load()
  } catch (e) {
    d.error = httpMessage(e, { newfolder: 'create folders here', rename: 'rename this', move: 'move this', delete: 'delete this' }[d.kind])
  } finally {
    if (dialog.value) dialog.value.busy = false
  }
}

// A listing that fails keeps the last good view and says so (Move here stays off); a folder
// that is simply gone (404) reads as empty. Only the latest click may write.
async function pickerGo(p) {
  const seq = ++pickerSeq
  let r
  try {
    r = await dav.list(uid, mountName.value, p)
  } catch {
    if (seq === pickerSeq) picker.value = { ...picker.value, error: "Couldn't open that folder. Try again." }
    return
  }
  if (seq !== pickerSeq) return
  picker.value = { path: p, folders: sortEntries(r.entries.filter((e) => e.isDir)), error: '' }
}

// ---- upload
function chooseFiles() { fileInput.value?.click() }
function onPick(ev) { startUploads(Array.from(ev.target.files || [])); ev.target.value = '' }
function onDrop(ev) {
  dragging.value = false
  const files = Array.from(ev.dataTransfer?.files || []).filter((f) => f.size > 0 || f.type)
  if (files.length) startUploads(files)
}

// One listing per batch decides every name. If it fails (or the folder is gone) nothing is
// sent: guessing would let a same-named file be replaced.
async function startUploads(files) {
  const target = path.value
  let taken
  try {
    const folder = await dav.list(uid, mountName.value, target)
    if (!folder.exists) throw new Error('Folder missing')
    taken = folder.entries.map((e) => e.name)
  } catch (e) {
    uploads.value.push({ id: ++uploadSeq, name: 'Upload', progress: 0, error: httpMessage(e, 'upload here'), done: false })
    return
  }
  // Names are claimed synchronously, before any worker starts, so they never collide.
  const items = files.map((file) => {
    const name = uniqueName(stripLeadingDots(file.name) || 'file', taken)
    taken.push(name)
    const item = { id: ++uploadSeq, name, progress: 0, error: '', done: false, file, target, claimed: taken }
    uploads.value.push(item)
    return item
  })
  let next = 0
  let ok = false
  const worker = async () => {
    while (next < items.length) {
      if (await runUpload(items[next++], false)) ok = true
    }
  }
  await Promise.all(Array.from({ length: Math.min(UPLOAD_POOL, items.length) }, worker))
  if (ok) await load()
}

// The server refuses to overwrite (412). Re-read the folder and take a name that is free there
// and not claimed by another file in this batch. Null when the folder cannot be read.
async function freshName(item) {
  try {
    const r = await dav.list(uid, mountName.value, item.target)
    if (!r.exists) return null
    const claimed = item.claimed || []
    const name = uniqueName(stripLeadingDots(item.file.name) || 'file', [...r.entries.map((e) => e.name), ...claimed])
    claimed.push(name)
    return name
  } catch {
    return null
  }
}

async function runUpload(item, reload = true) {
  const row = uploads.value.find((u) => u.id === item.id) || item
  row.error = ''
  row.progress = 0
  let ok = false
  for (let retries = 0; ; retries++) {
    try {
      await dav.upload(uid, mountName.value, item.file, joinPath(item.target, row.name), { onProgress: (f) => { row.progress = f } })
      row.done = true
      row.progress = 1
      record('upload', { path: joinPath(item.target, row.name) })
      ok = true
      break
    } catch (e) {
      const name = e?.response?.status === 412 && retries < 2 ? await freshName(item) : null
      if (!name) { row.error = httpMessage(e, 'upload this file'); break }
      row.name = name
    }
  }
  if (ok && reload) await load()
  return ok
}
function dismissUpload(id) { uploads.value = uploads.value.filter((u) => u.id !== id) }

</script>

<template>
  <section
    class="phx"
    :class="{ 'phx--drag': dragging }"
    aria-label="Project Files - Folders"
    @dragover.prevent="dragging = true"
    @dragleave.self="dragging = false"
    @drop.prevent="onDrop"
  >
    <nav class="phx__crumbs" aria-label="Folder path">
      <ol>
        <li v-for="(c, i) in trail" :key="c.path">
          <span v-if="i === trail.length - 1" aria-current="page">{{ c.name }}</span>
          <button v-else type="button" class="phx__link" @click="go(c.path)">{{ c.name }}</button>
        </li>
      </ol>
    </nav>


    <div class="phx__bar">
      <button type="button" class="phx__btn" :disabled="!canWrite" @click="openDialog('newfolder')">New folder</button>
      <div class="phx__newfile" @focusout="closeNewFileMenu" @keydown.esc="newFileMenu = false">
        <button
          type="button"
          class="phx__btn"
          :disabled="!canWrite"
          aria-haspopup="menu"
          :aria-expanded="newFileMenu ? 'true' : 'false'"
          @click="toggleNewFileMenu"
        >
          Create New File
        </button>
        <ul v-if="newFileMenu" ref="newFileMenuEl" class="phx__newfile-menu" role="menu" aria-label="Create New File">
          <li v-for="t in OFFICE_TYPES" :key="t.type" role="none">
            <button
              type="button"
              role="menuitem"
              class="phx__newfile-item"
              :class="'phx__newfile-item--' + t.tone"
              :data-type="t.type"
              @click="pickNewFile(t)"
            >
              <span class="phx__newfile-chip" aria-hidden="true"><PhIcon :name="t.icon" :size="18" /></span>
              <span>{{ t.label }}</span>
            </button>
          </li>
        </ul>
      </div>
      <button type="button" class="phx__btn" :disabled="!canWrite" @click="chooseFiles">Upload New File</button>
      <button
        v-if="canWrite || hist.length"
        type="button"
        class="phx__btn"
        :disabled="!pending || undoBusy"
        :title="pending ? 'Undo: ' + history.describe(pending) : 'Nothing to undo'"
        @click="undoLast"
      >
        {{ undoBusy ? 'Undoing…' : 'Undo Change' }}
      </button>
      <button
        v-if="canWrite || hist.length"
        type="button"
        class="phx__btn"
        :aria-expanded="showHistory ? 'true' : 'false'"
        aria-controls="phx-history"
        @click="showHistory = !showHistory"
      >
        History{{ hist.length ? ` (${hist.length})` : '' }}
      </button>
      <input ref="fileInput" type="file" multiple class="phx__hidden" aria-label="Choose files to upload" @change="onPick" />
      <span class="phx__spacer" />
      <!-- One labelled control for field + direction, worded like the member directory's Sort. -->
      <label class="phx__sort">
        <span class="phx__sortlabel">Sort</span>
        <select v-model="sortValue" aria-label="Sort files by">
          <option v-for="o in SORT_OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
      </label>
      <div class="phx__layout" role="group" aria-label="Layout">
        <button type="button" class="phx__layout-btn" :aria-pressed="view === 'grid' ? 'true' : 'false'" title="Grid view" @click="view = 'grid'">
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><rect x="1.5" y="1.5" width="5" height="5" rx="1" /><rect x="9.5" y="1.5" width="5" height="5" rx="1" /><rect x="1.5" y="9.5" width="5" height="5" rx="1" /><rect x="9.5" y="9.5" width="5" height="5" rx="1" /></svg>
          <span>Grid</span>
        </button>
        <button type="button" class="phx__layout-btn" :aria-pressed="view === 'list' ? 'true' : 'false'" title="List view" @click="view = 'list'">
          <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><rect x="1.5" y="2.5" width="13" height="2.5" rx="1" /><rect x="1.5" y="6.75" width="13" height="2.5" rx="1" /><rect x="1.5" y="11" width="13" height="2.5" rx="1" /></svg>
          <span>List</span>
        </button>
      </div>
    </div>

    <p v-if="undoNotice" class="phx__note" role="status">{{ undoNotice }}</p>

    <aside v-if="showHistory" id="phx-history" class="phx__history" aria-label="Your recent changes">
      <header class="phx__hhead">
        <h3>Your recent changes</h3>
        <button type="button" class="phx__link" aria-label="Close history" @click="showHistory = false">Close</button>
      </header>
      <p class="phx__note">This session only. Undo goes newest first.</p>
      <p v-if="!hist.length" class="phx__note">No changes yet.</p>
      <ol v-else class="phx__hlist">
        <li v-for="e in hist" :key="e.id" :class="{ 'phx__hitem--undone': e.undone }">
          <span class="phx__hdesc">{{ history.describe(e) }}</span>
          <span class="phx__meta">{{ relativeTime(Math.floor(e.at / 1000), Date.now()) }}{{ e.undone ? ' · undone' : '' }}</span>
          <span v-if="e.error && !e.undone" class="phx__err">{{ e.error }}</span>
          <button v-if="pending && e.id === pending.id" type="button" class="phx__btn" :disabled="undoBusy" @click="undoLast">Undo</button>
        </li>
      </ol>
      <button v-if="hist.length" type="button" class="phx__link" @click="clearHistory">Clear history</button>
    </aside>

    <ul v-if="uploads.length" class="phx__uploads" aria-label="Uploads">
      <li v-for="u in uploads" :key="u.id">
        <span class="phx__uname">{{ u.name }}</span>
        <progress v-if="!u.error && !u.done" max="1" :value="u.progress" :aria-label="'Uploading ' + u.name" />
        <span v-if="u.done" class="phx__ok">Uploaded</span>
        <span v-if="u.error" class="phx__err" role="alert">{{ u.error }}</span>
        <button v-if="u.error && u.file" type="button" class="phx__link" @click="runUpload(u)">Retry</button>
        <button v-if="u.done || u.error" type="button" class="phx__link" :aria-label="'Dismiss ' + u.name" @click="dismissUpload(u.id)">Dismiss</button>
      </li>
    </ul>

    <p v-if="loading" class="phx__note">Loading files</p>
    <p v-else-if="error" class="phx__err" role="alert">{{ error }} <button type="button" class="phx__link" @click="load">Retry</button></p>
    <p v-else-if="entries.length === 0" class="phx__note">
      This folder is empty. Drop files here{{ canWrite ? ' or use Upload New File.' : '.' }}
    </p>

    <ul v-else class="phx__items" :class="view === 'grid' ? 'phx__items--grid' : 'phx__items--list'">
      <li v-for="e in entries" :key="e.wiki ? 'w:' + e.url : e.path" class="phx__item">
        <button type="button" class="phx__open" @click="open(e)">
          <span class="phx__thumb">
            <img v-if="hasPreview(e) && !noPreview.has(e.fileId)" :src="previewUrl(e)" alt="" loading="lazy" @error="noPreview.add(e.fileId)" />
            <PhIcon v-else :name="entryKind(e)" :size="view === 'grid' ? 40 : 22" />
          </span>
          <span class="phx__name">{{ e.label ?? e.name }}</span>
          <span class="phx__meta phx__size">{{ e.isDir ? '' : e.wiki ? 'Wiki page' : formatSize(e.size) }}</span>
          <span class="phx__meta">{{ e.mtime ? relativeTime(Math.floor(e.mtime / 1000), Date.now()) : '' }}</span>
        </button>
        <div v-if="!e.wiki && !e.virtual" class="phx__actions">
          <a v-if="!e.isDir" class="phx__act" :href="downloadUrl(e)" :download="e.name" :aria-label="'Download ' + e.name">Download</a>
          <button v-if="e.canRename" type="button" class="phx__act" :aria-label="'Rename ' + e.name" @click="openDialog('rename', e)">Rename</button>
          <button v-if="e.canRename" type="button" class="phx__act" :aria-label="'Move ' + e.name" @click="openDialog('move', e)">Move</button>
          <button v-if="e.canDelete" type="button" class="phx__act phx__act--danger" :aria-label="'Delete ' + e.name" @click="openDialog('delete', e)">Delete</button>
        </div>
      </li>
    </ul>

    <div v-if="dragging" class="phx__drop" aria-hidden="true">Drop to upload</div>

    <div v-if="dialog" ref="dialogRoot" class="phx__scrim">
      <form class="phx__dialog" role="dialog" aria-modal="true" :aria-label="dialog.kind" @submit.prevent="submitDialog">
        <template v-if="dialog.kind === 'delete'">
          <h3>Delete "{{ dialog.entry.name }}"?</h3>
          <p>It moves to the trash, where it can be restored.</p>
        </template>
        <template v-else-if="dialog.kind === 'move'">
          <h3>Move "{{ dialog.entry.name }}"</h3>
          <p class="phx__note">To: /{{ picker.path }}</p>
          <ul class="phx__picker">
            <li v-if="picker.path !== ''"><button type="button" class="phx__link" @click="pickerGo(parentPath(picker.path))">.. (up)</button></li>
            <li v-for="f in picker.folders" :key="f.path"><button type="button" class="phx__link" @click="pickerGo(f.path)">{{ f.name }}</button></li>
          </ul>
          <p v-if="picker.error" class="phx__err" role="alert">{{ picker.error }}</p>
        </template>
        <template v-else>
          <h3>{{ dialog.kind === 'rename' ? 'Rename' : dialog.kind === 'newfile' ? 'New ' + dialog.type.label.toLowerCase() : 'New folder' }}</h3>
          <p v-if="dialog.kind === 'newfile'" class="phx__note">In /{{ path }} · opens in a new tab</p>
          <label class="phx__hidden" for="phx-name">Name</label>
          <input id="phx-name" ref="dialogInput" v-model="dialog.value" type="text" maxlength="255" :disabled="dialog.busy" />
        </template>
        <p v-if="dialog.error" class="phx__err" role="alert">{{ dialog.error }}</p>
        <div class="phx__dactions">
          <button type="button" class="phx__btn" :disabled="dialog.busy" @click="closeDialog">Cancel</button>
          <button type="submit" class="phx__btn phx__btn--primary" :disabled="dialog.busy || (dialog.kind === 'move' && !!picker.error)">
            {{ dialog.kind === 'delete' ? 'Delete' : dialog.kind === 'move' ? 'Move here' : dialog.kind === 'rename' ? 'Rename' : 'Create' }}
          </button>
        </div>
      </form>
    </div>
  </section>
</template>

<style scoped>
.phx { position: relative; display: flex; flex-direction: column; gap: var(--ph-space-3, 12px); padding: var(--ph-space-4, 16px); color: var(--ph-color-text, var(--color-main-text)); font-family: var(--ph-font-body, var(--font-face)); }
.phx--drag { outline: 2px dashed var(--ph-color-primary, var(--color-primary-element)); outline-offset: -6px; }
.phx__hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.phx__crumbs ol { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin: 0; padding: 0; list-style: none; }
.phx__crumbs li { display: inline-flex; align-items: center; min-height: 32px; }
.phx__crumbs li + li::before { content: '/'; margin-inline-end: 4px; color: var(--ph-color-text-muted, var(--color-text-maxcontrast)); }
.phx__bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--ph-space-2, 8px); }
.phx__spacer { flex: 1; }
.phx__btn, .phx__act { min-height: 36px; padding: 0 var(--ph-space-3, 12px); border-radius: var(--ph-radius-md, 8px); border: 1px solid var(--ph-color-border, var(--color-border)); background: var(--ph-color-surface-raised, var(--color-main-background)); color: inherit; font: inherit; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
.phx__sort { display: inline-flex; align-items: stretch; min-height: 36px; border: 1px solid var(--ph-color-border, var(--color-border)); border-radius: var(--ph-radius-md, 8px); background: var(--ph-color-surface-raised, var(--color-main-background)); overflow: hidden; }
.phx__sortlabel { display: inline-flex; align-items: center; padding: 0 var(--ph-space-2, 8px) 0 var(--ph-space-3, 12px); border-right: 1px solid var(--ph-color-border, var(--color-border)); font-size: var(--ph-text-sm, 0.875rem); font-weight: 700; color: var(--ph-color-text-muted, var(--color-text-maxcontrast)); }
.phx__sort select { min-height: 34px; margin: 0; padding: 0 var(--ph-space-3, 12px); border: 0; border-radius: 0; background: transparent; color: inherit; font: inherit; cursor: pointer; }
.phx__sort:focus-within { outline: 2px solid var(--ph-color-link, var(--color-primary-element)); outline-offset: 1px; }
.phx__btn:disabled { opacity: 0.5; cursor: default; }
.phx__btn--primary { background: var(--ph-color-primary, var(--color-primary-element)); color: var(--ph-color-primary-contrast, var(--color-primary-element-text)); border-color: transparent; }
/* Same look as the home page's Grid/List toggle (.ph-layout-toggle in css/projecthub.css). */
.phx__layout { display: inline-flex; flex-shrink: 0; padding: 3px; gap: 2px; border: 1px solid var(--ph-color-border, var(--color-border)); border-radius: var(--ph-radius-md, 8px); background: var(--ph-color-surface, var(--color-main-background)); }
.phx__layout-btn { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; margin: 0; padding: 0 12px; border: 0; border-radius: calc(var(--ph-radius-md, 8px) - 3px); background: transparent; color: var(--ph-color-text-muted, var(--color-text-maxcontrast)); font: inherit; font-size: var(--ph-text-sm, 0.875rem); font-weight: 700; cursor: pointer; }
.phx__layout-btn svg { fill: currentColor; }
.phx__layout-btn:hover { color: var(--ph-color-text, var(--color-main-text)); }
.phx__layout-btn[aria-pressed='true'] { background: var(--ph-color-primary-soft, var(--color-primary-element-light)); color: var(--ph-color-text, var(--color-main-text)); }
.phx__layout-btn:focus-visible { outline: 2px solid var(--ph-color-link, var(--color-primary-element)); outline-offset: 1px; }
.phx__link { background: none; border: 0; padding: 0; min-height: 32px; color: var(--ph-color-link, var(--color-primary-element)); font: inherit; cursor: pointer; }
.phx button:focus-visible, .phx a:focus-visible, .phx select:focus-visible, .phx input:focus-visible { outline: 2px solid var(--ph-color-primary, var(--color-primary-element)); outline-offset: 2px; }
.phx__items { list-style: none; margin: 0; padding: 0; }
.phx__items--list .phx__item { display: flex; align-items: center; border-bottom: 1px solid var(--ph-color-border, var(--color-border)); }
.phx__items--list .phx__open { display: grid; grid-template-columns: 40px minmax(0, 1fr) 90px 130px; align-items: center; flex: 1; min-width: 0; }
.phx__items--grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(168px, 100%), 1fr)); gap: var(--ph-space-3, 12px); }
.phx__items--grid .phx__item { min-width: 0; border: 1px solid var(--ph-color-border, var(--color-border)); border-radius: var(--ph-radius-lg, 12px); padding: var(--ph-space-2, 8px); display: flex; flex-direction: column; gap: var(--ph-space-2, 8px); }
.phx__items--grid .phx__open { display: flex; flex-direction: column; align-items: center; gap: 4px; width: 100%; min-width: 0; padding: var(--ph-space-2, 8px) 4px 0; text-align: center; }
.phx__items--grid .phx__thumb { width: 96px; height: 96px; flex-shrink: 0; }
/* Names wrap to two lines instead of overflowing the tile. */
.phx__items--grid .phx__name { max-width: 100%; white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.3; }
/* Actions sit in an even grid under the tile, never pushed outside it. */
.phx__items--grid .phx__actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; margin-top: auto; }
.phx__items--grid .phx__act { justify-content: center; min-width: 0; padding: 0 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.phx__open { background: none; border: 0; color: inherit; font: inherit; text-align: start; cursor: pointer; min-height: 44px; padding: 0 var(--ph-space-2, 8px); }
.phx__thumb { width: 32px; height: 32px; display: inline-flex; align-items: center; justify-content: center; overflow: hidden; border-radius: 4px; }
.phx__thumb img { width: 100%; height: 100%; object-fit: cover; background: #fff; border: 1px solid var(--ph-color-border, var(--color-border)); box-sizing: border-box; }
.phx__name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.phx__meta { font-size: 0.85em; color: var(--ph-color-text-muted, var(--color-text-maxcontrast)); }
.phx__actions { display: flex; flex-wrap: wrap; gap: 4px; }
.phx__act { min-height: 32px; font-size: 0.85em; }
.phx__act--danger { color: var(--color-error-text, #c9302c); }
.phx__uploads { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.phx__uploads li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.phx__uname { font-weight: 600; }
.phx__err { color: var(--color-error-text, #c9302c); margin: 0; }
.phx__ok { color: var(--color-success-text, #2d7a3a); }
.phx__note { margin: 0; color: var(--ph-color-text-muted, var(--color-text-maxcontrast)); }
.phx__drop { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.35); color: #fff; font-size: 1.2em; font-weight: 700; pointer-events: none; }
.phx__scrim { position: fixed; inset: 0; z-index: 10000; background: rgba(0, 0, 0, 0.4); display: flex; align-items: center; justify-content: center; padding: 16px; }
.phx__dialog { background: var(--ph-color-surface-raised, var(--color-main-background)); border-radius: var(--ph-radius-lg, 12px); padding: var(--ph-space-4, 16px); width: min(420px, 100%); display: flex; flex-direction: column; gap: var(--ph-space-2, 8px); }
.phx__dialog h3 { margin: 0; }
.phx__dialog input { box-sizing: border-box; width: 100%; min-height: 36px; padding: 0 8px; font: inherit; }
.phx__dialog input[type='radio'], .phx__dialog input[type='checkbox'] { width: auto; }
.phx__dactions { display: flex; justify-content: flex-end; gap: 8px; }
.phx__history { position: fixed; top: var(--header-height, 50px); right: 0; bottom: 0; z-index: 9000; width: min(360px, 100%); overflow: auto; box-sizing: border-box; padding: var(--ph-space-4, 16px); display: flex; flex-direction: column; gap: var(--ph-space-2, 8px); background: var(--ph-color-surface-raised, var(--color-main-background)); border-left: 1px solid var(--ph-color-border, var(--color-border)); box-shadow: -4px 0 16px rgba(0, 0, 0, 0.12); }
.phx__hhead { display: flex; align-items: center; justify-content: space-between; }
.phx__hhead h3 { margin: 0; }
.phx__hlist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--ph-space-2, 8px); }
.phx__hlist li { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding-bottom: var(--ph-space-2, 8px); border-bottom: 1px solid var(--ph-color-border, var(--color-border)); }
.phx__hdesc { overflow-wrap: anywhere; }
.phx__hitem--undone .phx__hdesc { text-decoration: line-through; color: var(--ph-color-text-muted, var(--color-text-maxcontrast)); }
.phx__picker { list-style: none; margin: 0; padding: 0; max-height: 200px; overflow: auto; }
@media (max-width: 599px) {
  .phx__spacer { display: none; }
  .phx__bar > .phx__btn { flex: 1 1 auto; justify-content: center; }
  .phx__items--grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--ph-space-2, 8px); }
  .phx__items--grid .phx__thumb { width: 64px; height: 64px; }
  .phx__items--list .phx__open { grid-template-columns: 32px minmax(0, 1fr); }
  .phx__items--list .phx__meta { display: none; }
  .phx__items--list .phx__item { flex-wrap: wrap; padding-bottom: 4px; }
  /* The name gets the full row; actions wrap underneath instead of squeezing it to nothing. */
  .phx__items--list .phx__open { flex: 1 1 100%; }
  .phx__items--list .phx__actions { padding-inline-start: 40px; }
}
@media (max-width: 359px) {
  .phx__items--grid { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: reduce) { .phx * { transition: none !important; } }
.phx__newfile { position: relative; display: inline-flex; }
.phx__newfile-menu {
  position: absolute; z-index: 20; top: calc(100% + 4px); left: 0; min-width: 220px;
  margin: 0; padding: var(--ph-space-1, 4px); list-style: none;
  border-radius: var(--ph-radius-md, 8px); border: 1px solid var(--ph-color-border, var(--color-border));
  background: var(--ph-color-surface-raised, var(--color-main-background)); box-shadow: var(--ph-shadow-card, 0 4px 16px rgba(0, 0, 0, 0.15));
}
.phx__newfile-item {
  --tone: var(--ph-color-primary, var(--color-primary-element));
  display: flex; align-items: center; gap: var(--ph-space-2, 8px); width: 100%; min-height: 40px;
  padding: var(--ph-space-1, 4px) var(--ph-space-2, 8px); border: 0; border-radius: var(--ph-radius-md, 8px);
  background: transparent; color: inherit; font: inherit; font-weight: 600; text-align: start; cursor: pointer;
}
.phx__newfile-item--doc { --tone: var(--ph-ft-doc); }
.phx__newfile-item--sheet { --tone: var(--ph-ft-sheet); }
.phx__newfile-item--slides { --tone: var(--ph-ft-slides); }
.phx__newfile-item--draw { --tone: var(--ph-ft-draw); }
.phx__newfile-item--md { --tone: var(--ph-ft-md); }
.phx__newfile-item--txt { --tone: var(--ph-ft-txt); }
.phx__newfile-item:hover, .phx__newfile-item:focus-visible { background: color-mix(in srgb, var(--tone) 10%, transparent); outline: none; }
.phx__newfile-chip {
  display: inline-flex; flex: none; align-items: center; justify-content: center; width: 30px; height: 30px;
  border-radius: var(--ph-radius-md, 8px); color: var(--tone); --ph-icon-color: var(--tone);
  background: color-mix(in srgb, var(--tone) 14%, transparent);
}
</style>
