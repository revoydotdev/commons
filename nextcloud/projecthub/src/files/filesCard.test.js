import { describe, it, expect, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('@nextcloud/initial-state', () => ({ loadState: () => ({ id: 7 }) }))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))
vi.mock('@nextcloud/axios', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

import FilesCard from './FilesCard.vue'

const data = { recent: [
  { name: 'Plan.docx', url: '/apps/files/files/20?dir=%2FTeam&openfile=true', ts: 1792000000, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  { name: 'pic.png', url: '/apps/files/files/21?dir=%2FTeam&openfile=true', ts: 1792000000, mime: 'image/png' },
] }

describe('FilesCard', () => {
  it('links recent files through /f/<id>, not the files-app viewer url', () => {
    const w = mount(FilesCard, { props: { status: 'ready', data, href: '/p/7/files' } })
    const hrefs = w.findAll('a.ph-row__link').map((a) => a.attributes('href'))
    expect(hrefs).toEqual(['/f/20', '/f/21'])
  })
  it('leaves file creation to the Files - Folders tab', () => {
    const w = mount(FilesCard, { props: { status: 'ready', data, href: '/p/7/files' } })
    expect(w.text()).not.toContain('Create New File')
  })
  it('shows the empty state with no files', () => {
    const w = mount(FilesCard, { props: { status: 'ready', data: { recent: [] }, href: '/p/7/files' } })
    expect(w.text()).toContain('No files yet')
  })
})
