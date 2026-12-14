// View registry for the in-hub tabs.
//
// Interface contract for a tab view: a Vue component that
//   - takes `projectId` (Number, required): the collective id; it must load only that
//     project's data and never enumerate other projects, boards, calendars or folders;
//   - optionally takes `rest` (String): the part of the URL after the tab, e.g. the
//     folder path for /p/7/files/Docs/Plans. It may update the URL through the injected
//     `phNavigate({ tab, rest })`;
//   - renders inside the shell: no header, no left navigation.
// Lane B mounts src/files/FileExplorer.vue at 'files'; lane C mounts
// src/todos/TodosView.vue at 'todos' and src/components/board/BoardView.vue at 'board'.
//
// Every tab but Home is its own chunk (js/chunks/, see vite.config.mjs), fetched the first
// time the tab is opened, so a visit to Home does not download the other four.
import { defineAsyncComponent, defineComponent, h } from 'vue'
import TabLoadError from './TabLoadError.vue'

const TabLoading = defineComponent({
  name: 'TabLoading',
  render: () => h('p', { class: 'ph-tab-loading', role: 'status' }, 'Loading…'),
})

export function lazyView(loader) {
  return defineAsyncComponent({
    loader,
    loadingComponent: TabLoading,
    delay: 200,
    errorComponent: TabLoadError,
    // One retry covers a dropped connection; a chunk missing after a deploy fails again and
    // shows TabLoadError, which offers a reload.
    onError(err, retry, fail, attempts) {
      if (attempts <= 1) retry()
      else fail()
    },
  })
}

export const VIEWS = {
  // refreshesOnActivate: the view refetches in the background in onActivated, so the shell
  // always reuses its cached instance. Others are reused only while fresh (viewCache.js).
  files: { component: lazyView(() => import('../files/FileExplorer.vue')), props: {}, refreshesOnActivate: false },
  todos: { component: lazyView(() => import('../todos/TodosView.vue')), props: {}, refreshesOnActivate: false },
  board: { component: lazyView(() => import('../components/board/BoardView.vue')), props: {}, refreshesOnActivate: true },
  schedule: { component: lazyView(() => import('../schedule/ScheduleView.vue')), props: {}, refreshesOnActivate: true },
}
