// Message Board sub-routes under /p/{id}/board/<rest>.

/** '' -> list, 'new' -> new post form, '12' -> post 12. Anything else falls back to the list. */
export function parseBoardRest(rest) {
  const m = /^(new|\d+)\/?$/.exec(rest || '')
  if (!m) return { view: 'list' }
  return m[1] === 'new' ? { view: 'new' } : { view: 'post', postId: Number(m[1]) }
}
