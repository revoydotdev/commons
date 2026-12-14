import axios from '@nextcloud/axios'
import { generateUrl } from '@nextcloud/router'

/**
 * One entry per creatable file type; the server's DocumentsService::TYPES is the source of
 * truth. `tone` selects the --ph-ft-<tone> colour token, `icon` an img/icons/ file.
 */
export const OFFICE_TYPES = [
  { type: 'docx', label: 'Document', defaultName: 'Untitled document', icon: 'document', tone: 'doc' },
  { type: 'xlsx', label: 'Spreadsheet', defaultName: 'Untitled spreadsheet', icon: 'file-spreadsheet', tone: 'sheet' },
  { type: 'pptx', label: 'Presentation', defaultName: 'Untitled presentation', icon: 'file-presentation', tone: 'slides' },
  { type: 'odg', label: 'Drawing', defaultName: 'Untitled drawing', icon: 'file-drawing', tone: 'draw' },
  { type: 'md', label: 'Markdown', defaultName: 'Untitled note', icon: 'file-markdown', tone: 'md' },
  { type: 'txt', label: 'Text file', defaultName: 'Untitled text file', icon: 'file-text', tone: 'txt' },
]

/** User-facing text for each error code the documents endpoint can return. */
export const ERROR_TEXT = {
  forbidden: "You don't have permission to add documents to this project.",
  office_unavailable: 'Office editing is not available right now.',
  invalid_name: 'That name can\'t be used. Try another.',
  invalid_type: 'Unknown document type.',
  invalid_dir: "Files can't be created in that folder.",
  no_folder: 'This project has no shared folder.',
  create_failed: "Couldn't create the document. Try again.",
}

export function errorMessage(err) {
  const code = err?.response?.data?.error
  return ERROR_TEXT[code] || ERROR_TEXT.create_failed
}

/** `dir` is a path inside the project folder ('' = its root), as Files - Folders shows it. */
export function createDocument(projectId, type, name, dir = '') {
  return axios
    .post(generateUrl(`/apps/projecthub/p/${projectId}/documents`), dir ? { type, name, dir } : { type, name })
    .then((r) => r.data)
}
