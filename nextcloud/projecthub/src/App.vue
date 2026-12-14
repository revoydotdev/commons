<script setup>
import { computed, reactive, ref } from 'vue'
import { loadState } from '@nextcloud/initial-state'
import { generateUrl } from '@nextcloud/router'
import { WIDGETS, fetchWidgets } from './api.js'
import { postCardToChat, seedDeckBoard } from './lib/crosslinks.js'
import CreatePollDialog from './components/CreatePollDialog.vue'
import ProjectHeader from './components/ProjectHeader.vue'
import ToolCard from './components/ToolCard.vue'
import TodosPreview from './components/previews/TodosPreview.vue'
import SchedulePreview from './components/previews/SchedulePreview.vue'
import ChatPreview from './components/previews/ChatPreview.vue'
import FilesCard from './files/FilesCard.vue'
import CreateFileCard from './components/office/CreateFileCard.vue'
import ActivityFeed from './components/ActivityFeed.vue'
import AssignmentList from './components/AssignmentList.vue'
import BoardPreview from './components/board/BoardPreview.vue'
import HillChart from './components/hill/HillChart.vue'

// Header renders straight from initial state: no loading state.
const project = reactive(loadState('projecthub', 'project'))
const me = (() => { try { return loadState('projecthub', 'user') } catch { return null } })()
const links = project.links || {}
// Files, To-dos and Schedule are native hub tabs; wiki and chat leave the hub.
const hub = (tab) => generateUrl(`/apps/projecthub/p/${project.id}/${tab}`)
// A Talk link with no room token (".../call/") would open an empty Talk, so treat it as missing.
const talkUrl = links.talk && !/\/call\/?$/.test(String(links.talk).split(/[?#]/)[0]) ? links.talk : ''
const copyTalkStatus = ref('')

async function copyTalkLink() {
  try {
    await navigator.clipboard.writeText(new URL(talkUrl, window.location.origin).href)
    copyTalkStatus.value = 'Link copied'
  } catch {
    copyTalkStatus.value = 'Could not copy link'
  }
}

const locale = document.documentElement.lang || undefined

const widgets = reactive(
  Object.fromEntries(WIDGETS.map((w) => [w, { status: 'loading', data: null }])),
)
// Message Board and hill chart are part of the same batch (their own routes answer the same data).
const board = reactive({ status: 'loading', data: null })
const hill = reactive({ status: 'loading', data: null })
const HOME_BATCH = [...WIDGETS, 'board', 'hill']

// One failed widget shows its own error state; the others still render.
function place(name, entry) {
  const next = { status: entry?.ok ? 'ready' : 'error', data: entry?.ok ? entry.data : null }
  if (name === 'board') Object.assign(board, next)
  else if (name === 'hill') Object.assign(hill, next)
  else widgets[name] = next
}

// A failed batch leaves every widget in its error state; the per-widget routes stay for other callers.
fetchWidgets(project.id, HOME_BATCH)
  .then((batch) => HOME_BATCH.forEach((name) => place(name, batch?.[name])))
  .catch(() => HOME_BATCH.forEach((name) => place(name)))

const showBoardCard = computed(() => !(board.status === 'ready' && board.data?.available === false))
const showHill = computed(() => hill.status === 'ready' && hill.data?.available === true)
const chatToken = computed(() => widgets.chat.data?.token || '')
const deckBoardId = computed(() => widgets.chat.data?.deckBoardId || hill.data?.board?.id || null)

// Deck's "Create a card" dialog in Talk preselects the last board; make it this project's.
function onChatClick() {
  seedDeckBoard(deckBoardId.value)
}

// Talk polls: the project's room token scopes the poll to this project.
const pollOpen = ref(false)
const canPoll = computed(() => !!chatToken.value && !!talkUrl)

const discussError = ref('')
// One post per click-through: a second click while the first is in flight would put the
// card in the chat twice. On success the page navigates away, so the flag stays set.
let discussing = false
function discuss(card) {
  if (discussing) return
  discussing = true
  discussError.value = ''
  postCardToChat(chatToken.value, card.url)
    .then(() => {
      window.location.href = talkUrl
    })
    .catch(() => {
      discussing = false
      discussError.value = 'Could not post to the chat.'
    })
}


// The dialog's add result refreshes the avatar stack without a reload.
function onMembersChanged({ members, memberTotal, tiers }) {
  project.members = members
  project.memberTotal = memberTotal
  if (tiers) project.tiers = tiers
}

const activities = computed(() => widgets.activity.data?.activities ?? [])
const assignments = computed(() => widgets.assignments.data?.cards ?? [])

// Chat unread may be an int (current backend) or a boolean (older one).
const chatBadge = computed(() => {
  const u = widgets.chat.data?.unread
  const n = typeof u === 'number' ? u : u ? 1 : 0
  return n > 0 ? n : null
})
</script>

<template>
  <div class="ph-root">
    <ProjectHeader
      :project="project"
      :me="me"
      @members-changed="onMembersChanged"
    />

    <main class="ph-main">
      <section class="ph-section" aria-labelledby="ph-tools-title">
        <h2 id="ph-tools-title" class="ph-visually-hidden">Tools</h2>
        <nav aria-labelledby="ph-tools-title">
          <ul class="ph-tools">
            <li v-if="showBoardCard">
              <ToolCard :href="hub('board')" title="Message Board" icon="board">
                <BoardPreview :status="board.status" :data="board.data" :locale="locale" :post-href="hub('board')" />
              </ToolCard>
            </li>
            <li v-if="links.docs">
              <ToolCard :href="hub('files')" title="Files - Folders" icon="files">
                <FilesCard :status="widgets.files.status" :data="widgets.files.data" :href="hub('files')" :locale="locale" />
              </ToolCard>
            </li>
            <li v-if="links.docs">
              <CreateFileCard :project-id="project.id" />
            </li>
            <li v-if="links.tasks">
              <ToolCard :href="hub('todos')" title="To-Dos" icon="todos">
                <TodosPreview :status="widgets.todos.status" :data="widgets.todos.data" :href="hub('todos')" :locale="locale" />
              </ToolCard>
            </li>
            <li v-if="links.calendar">
              <ToolCard :href="hub('schedule')" title="Calendar" icon="schedule">
                <SchedulePreview :status="widgets.schedule.status" :data="widgets.schedule.data" :href="hub('schedule')" :locale="locale" />
              </ToolCard>
            </li>
            <li v-if="links.talk" @click.capture="onChatClick">
              <ToolCard :href="talkUrl" title="Talk" subtitle="Video conferencing and chat" icon="chat" :badge="talkUrl ? chatBadge : null">
                <ChatPreview :status="widgets.chat.status" :data="widgets.chat.data" :href="talkUrl" :locale="locale" />
                <button v-if="talkUrl" type="button" class="ph-copy-talk" @click.stop="copyTalkLink">Copy meeting link</button>
                <button v-if="canPoll" type="button" class="ph-copy-talk ph-create-poll" @click.stop="pollOpen = true">Create poll</button>
                <span v-if="copyTalkStatus" class="ph-copy-talk-status" role="status">{{ copyTalkStatus }}</span>
              </ToolCard>
            </li>
          </ul>
        </nav>
      </section>

      <section v-if="showHill" class="ph-panel ph-hill-panel" aria-labelledby="ph-hill-heading">
        <h2 id="ph-hill-heading" class="ph-panel__title">Hill Chart</h2>
        <HillChart :data="hill.data" :can-chat="!!chatToken && !!talkUrl" @discuss="discuss" />
        <p v-if="discussError" class="ph-hill-error" role="alert">{{ discussError }}</p>
      </section>

      <div class="ph-columns">
        <section class="ph-panel" aria-labelledby="ph-activity-title">
          <h2 id="ph-activity-title" class="ph-panel__title">Latest Activity</h2>
          <ActivityFeed :status="widgets.activity.status" :items="activities" />
        </section>
        <section class="ph-panel" aria-labelledby="ph-assign-title">
          <h2 id="ph-assign-title" class="ph-panel__title">Your Assignments</h2>
          <AssignmentList :status="widgets.assignments.status" :cards="assignments" />
        </section>
      </div>
    </main>

    <CreatePollDialog v-if="pollOpen" :token="chatToken" :talk-url="talkUrl" @close="pollOpen = false" />
  </div>
</template>

<style scoped>
.ph-root {
  min-height: 100%;
  box-sizing: border-box;
  background: var(--ph-color-bg, var(--color-main-background));
  color: var(--ph-color-text, var(--color-main-text));
  font-family: var(--ph-font-body, var(--font-face));
}

.ph-main {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 var(--ph-space-4, 16px) var(--ph-space-8, 32px);
  box-sizing: border-box;
}

.ph-section {
  margin-bottom: var(--ph-space-6, 24px);
}

.ph-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
  padding: 0;
}

.ph-tools {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  /* Every row takes the tallest card's height, so all tool cards share one size. */
  grid-auto-rows: 1fr;
  gap: var(--ph-space-4, 16px);
}

.ph-tools > li {
  display: flex;
  min-width: 0;
}

/* Any card in the grid (ToolCard, Create New File) fills its cell. */
.ph-tools > li > :deep(*) {
  flex: 1;
  min-width: 0;
}

.ph-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--ph-space-6, 24px);
}

.ph-panel {
  padding: var(--ph-space-4, 16px);
  border-radius: var(--ph-radius-lg, var(--border-radius-large, 12px));
  background: var(--ph-color-surface, var(--color-main-background));
  border: 1px solid var(--ph-color-border, var(--color-border));
  box-sizing: border-box;
  min-width: 0;
}

.ph-board-panel,
.ph-hill-panel {
  margin-bottom: var(--ph-space-6, 24px);
}

.ph-hill-error {
  color: var(--ph-color-error, var(--color-error));
}

.ph-copy-talk {
  margin-top: var(--ph-space-2, 8px);
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ph-color-link, var(--color-primary-element));
  cursor: pointer;
  font: inherit;
  text-decoration: underline;
}

.ph-create-poll {
  margin-left: var(--ph-space-3, 12px);
}

.ph-copy-talk-status {
  margin-left: var(--ph-space-2, 8px);
}

.ph-panel__title:focus-visible {
  outline: 3px solid var(--ph-focus-ring, var(--color-primary-element));
  outline-offset: 2px;
}

.ph-panel__title {
  margin: 0 0 var(--ph-space-3, 12px);
  font-family: var(--ph-font-display, var(--font-face));
  font-size: var(--ph-text-lg, 16px);
  font-weight: 700;
}

@media (min-width: 600px) {
  .ph-tools {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (min-width: 900px) {
  .ph-tools {
    grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
  }

  .ph-columns {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    align-items: start;
  }
}
</style>
