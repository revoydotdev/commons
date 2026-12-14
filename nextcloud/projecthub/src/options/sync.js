// Applies per-group options to Talk and Deck as the
// signed-in user, straight from the browser (no ProjectHub server hop).
// Endpoints verified against the installed apps on prod (2026-11-06):
//  - Talk 24.0.3 RoomController: POST room/{token}/notify|notify-calls|archive,
//    DELETE room/{token}/archive, apiVersion v4 only.
//  - Deck ConfigController (OCS): POST apps/deck/api/v1.0/config/{key} {value}.
// Never throws: each system reports 'ok' | 'skipped' | 'error'.
import axios from '@nextcloud/axios'
import { generateOcsUrl } from '@nextcloud/router'

const OCS = { headers: { 'OCS-APIRequest': 'true' } }
const TALK_LEVEL = { all: 1, mentions: 2, off: 3 }
const DECK_LEVEL = { all: 'all', mentions: 'assigned', off: 'off' }
const talkUrl = (token, tail) => generateOcsUrl(`apps/spreed/api/v4/room/${encodeURIComponent(token)}/${tail}`)

async function run(label, fn) {
  try {
    return (await fn()) || 'ok'
  } catch (e) {
    console.warn(`[projecthub] options sync: ${label} failed`, e?.response?.status ?? '', e?.message ?? e)
    return 'error'
  }
}

export async function applyNotifyLevel(group, level) {
  const res = group?.resources || {}
  const out = { talk: 'skipped', deck: 'skipped' }
  if (res.talkToken && TALK_LEVEL[level]) {
    out.talk = await run('talk notify', async () => {
      await axios.post(talkUrl(res.talkToken, 'notify'), { level: TALK_LEVEL[level] }, OCS)
      await axios.post(talkUrl(res.talkToken, 'notify-calls'), { level: level === 'off' ? 0 : 1 }, OCS)
    })
  }
  if (res.deckBoardId != null && DECK_LEVEL[level]) {
    out.deck = await run('deck notify', async () => {
      const key = encodeURIComponent(`board:${res.deckBoardId}:notify-due`)
      await axios.post(generateOcsUrl(`apps/deck/api/v1.0/config/${key}`), { value: DECK_LEVEL[level] }, OCS)
    })
  }
  return out
}
