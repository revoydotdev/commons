import { generateFilePath } from '@nextcloud/router'

// Tool / empty-state keys used by the cards, mapped to files in img/icons/.
const TOOL_ICONS = {
  docs: 'docs-and-files',
  todos: 'checklist',
  schedule: 'calendar',
  chat: 'chat',
  files: 'files',
  board: 'board',
  hill: 'hill',
}

// mimeKind() results mapped to the file-type icons.
const KIND_ICONS = {
  folder: 'folder',
  pdf: 'file-pdf',
  image: 'file-image',
  audio: 'file-audio',
  video: 'file-video',
  sheet: 'file-spreadsheet',
  presentation: 'file-presentation',
  archive: 'file-archive',
  doc: 'document',
  file: 'file-generic',
}

function iconFile(name) {
  return TOOL_ICONS[name] || KIND_ICONS[name] || name
}

export function iconUrl(name) {
  const file = `${iconFile(name)}.svg`
  try {
    return generateFilePath('projecthub', 'img/icons', file)
  } catch (e) {
    return `/apps/projecthub/img/icons/${file}`
  }
}
