import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@nextcloud/axios', () => ({ default: { post: vi.fn(), delete: vi.fn(), request: vi.fn() } }))
vi.mock('@nextcloud/router', () => ({
  generateOcsUrl: (p) => `/ocs/v2.php/${p}`,
  generateRemoteUrl: (p) => `https://nc.test/remote.php/${p}`,
}))

import axios from '@nextcloud/axios'
import { applyNotifyLevel } from './sync.js'

const group = (r = {}) => ({ id: 1, name: 'G', resources: { talkToken: 'tok', deckBoardId: 7, calendarUri: 'cal', ...r } })
const OCS = { headers: { 'OCS-APIRequest': 'true' } }

beforeEach(() => {
  axios.post.mockReset().mockResolvedValue({})
  axios.delete.mockReset().mockResolvedValue({})
  axios.request.mockReset().mockResolvedValue({})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('applyNotifyLevel', () => {
  it.each([['all', 1, 1, 'all'], ['mentions', 2, 1, 'assigned'], ['off', 3, 0, 'off']])(
    '%s', async (level, talk, calls, deck) => {
      expect(await applyNotifyLevel(group(), level)).toEqual({ talk: 'ok', deck: 'ok' })
      expect(axios.post).toHaveBeenCalledWith('/ocs/v2.php/apps/spreed/api/v4/room/tok/notify', { level: talk }, OCS)
      expect(axios.post).toHaveBeenCalledWith('/ocs/v2.php/apps/spreed/api/v4/room/tok/notify-calls', { level: calls }, OCS)
      expect(axios.post).toHaveBeenCalledWith('/ocs/v2.php/apps/deck/api/v1.0/config/board%3A7%3Anotify-due', { value: deck }, OCS)
    })
  it('skips missing resources', async () => {
    expect(await applyNotifyLevel(group({ talkToken: null, deckBoardId: null }), 'all')).toEqual({ talk: 'skipped', deck: 'skipped' })
    expect(axios.post).not.toHaveBeenCalled()
  })
  it('isolates a Talk failure from Deck', async () => {
    axios.post.mockImplementation(async (u) => { if (u.includes('spreed')) throw new Error('500') })
    expect(await applyNotifyLevel(group(), 'off')).toEqual({ talk: 'error', deck: 'ok' })
    expect(console.warn).toHaveBeenCalled()
  })
})
