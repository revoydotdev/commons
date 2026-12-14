import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@nextcloud/axios', () => ({ default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }))
vi.mock('@nextcloud/router', () => ({ generateUrl: (p) => p }))

import axios from '@nextcloud/axios'
import * as deck from './deckApi.js'

beforeEach(() => {
  for (const k of ['get', 'post', 'put', 'delete']) axios[k].mockReset().mockResolvedValue({ data: {} })
})

describe('moveCard', () => {
  it('addresses the TARGET stack in the URL (Deck 1.18 ignores the body stackId)', async () => {
    await deck.moveCard(2, { id: 7, stackId: 5 }, 6, 1)
    const [url, body, cfg] = axios.put.mock.calls[0]
    expect(url).toBe('/apps/deck/api/v1.0/boards/2/stacks/6/cards/7/reorder')
    expect(body).toEqual({ stackId: 6, order: 1 })
    expect(cfg.headers['OCS-APIRequest']).toBe('true')
  })
  it('same-column reorder uses the same stack', async () => {
    await deck.moveCard(2, { id: 7, stackId: 5 }, 5, 0)
    expect(axios.put.mock.calls[0][0]).toContain('/stacks/5/cards/7/reorder')
  })
})
