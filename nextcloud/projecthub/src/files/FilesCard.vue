<script setup>
// Home-page card for the merged Docs and Files tool (user-facing name: Files - Folders). Shows the
// project's recent files; creating files lives in the Files - Folders tab (/p/{id}/files).
// Props mirror the other previews so the Home page can mount it inside a ToolCard:
//   <FilesCard :status="widgets.files.status" :data="widgets.files.data" :href="hub('files')" :locale="locale" />
import { computed } from 'vue'
import { generateUrl } from '@nextcloud/router'
import { loadState } from '@nextcloud/initial-state'
import PreviewShell from '../components/previews/PreviewShell.vue'
import PhIcon from '../components/PhIcon.vue'
import { mimeKind, relativeTime } from '../lib/format.js'

const props = defineProps({
  status: { type: String, default: 'ready' },
  data: { type: Object, default: null },
  href: { type: String, default: '' },
  locale: { type: String, default: undefined },
  now: { type: Number, default: () => Date.now() },
  projectId: { type: Number, default: null },
  // Injected so tests do not navigate.
  navigate: { type: Function, default: (url) => window.location.assign(url) },
})

function resolveProjectId() {
  if (props.projectId !== null) return props.projectId
  try {
    return Number(loadState('projecthub', 'project')?.id) || null
  } catch {
    return null
  }
}
const pid = resolveProjectId()

// Rows link to /f/<fileId>, which redirects into the Files app; the widget's own url is the
// Files-app viewer url that NC 34 no longer auto-opens.
function fileLink(f) {
  const m = /\/files\/(\d+)/.exec(String(f?.url || ''))
  return m ? generateUrl(`/f/${m[1]}`) : f?.url || ''
}
const rows = computed(() =>
  (Array.isArray(props.data?.recent) ? props.data.recent.slice(0, 4) : []).map((f) => ({
    ...f,
    link: fileLink(f),
    kind: mimeKind(f?.mime),
  })),
)
</script>

<template>
  <div class="ph-filescard">
    <PreviewShell
      :status="status"
      :valid="Array.isArray(data?.recent)"
      :empty="rows.length === 0"
      empty-text="No files yet"
    >
      <ul class="ph-rows" aria-label="Recent files">
        <li v-for="(f, i) in rows" :key="f.url || i" class="ph-row">
          <PhIcon class="ph-filescard__icon" :name="f.kind" :size="22" />
          <div class="ph-row__main">
            <a v-if="f.link" class="ph-row__link" :href="f.link">{{ f.name || 'Untitled' }}</a>
            <span v-else class="ph-row__link">{{ f.name || 'Untitled' }}</span>
            <span v-if="relativeTime(f.ts, now, locale)" class="ph-row__meta">{{ relativeTime(f.ts, now, locale) }}</span>
          </div>
        </li>
      </ul>
    </PreviewShell>
  </div>
</template>

<style scoped>
.ph-filescard { display: flex; flex-direction: column; gap: var(--ph-space-2, 8px); }
.ph-filescard__icon { flex: none; color: var(--ph-color-text-muted, var(--color-text-maxcontrast)); }
</style>
