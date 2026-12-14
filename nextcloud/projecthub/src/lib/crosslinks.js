import axios from '@nextcloud/axios'
import { generateOcsUrl } from '@nextcloud/router'

// Deck's "Create a card" dialog inside Talk preselects the board it remembers
// under this key (deck/js/deck-talk.js). Seeding it makes the project's board
// the default. Same origin as Talk, so this is allowed; it is an unversioned
// Deck detail, so every access is guarded.
const DECK_BOARD_KEY = 'deck.selectedBoardId'

export function seedDeckBoard(boardId, storage) {
  try {
    const s = storage ?? window.localStorage
    if (boardId) s.setItem(DECK_BOARD_KEY, String(boardId))
  } catch (e) {
    // storage blocked: Deck falls back to its own last-used board
  }
}

/** Post a card link to the project's Talk room, as the signed-in user. */
export function postCardToChat(token, cardUrl) {
  const url = generateOcsUrl('apps/spreed/api/v1/chat/{token}', { token })
  const absolute = new URL(cardUrl, window.location.origin).href
  return axios.post(url, { message: absolute })
}

// Talk's Poll model (spreed lib/Model/Poll.php): MODE_PUBLIC=0, MODE_HIDDEN=1;
// maxVotes 0 = unlimited.
const POLL_RESULTS_PUBLIC = 0
const POLL_RESULTS_HIDDEN = 1

/**
 * Create a native Talk poll in the project's room, as the signed-in user. Talk
 * posts it into the chat itself, so it is scoped to the project by the token.
 */
export function createChatPoll(token, { question, options, multiple = false, hideResults = false }) {
  const url = generateOcsUrl('apps/spreed/api/v1/poll/{token}', { token })
  return axios.post(url, {
    question,
    options,
    resultMode: hideResults ? POLL_RESULTS_HIDDEN : POLL_RESULTS_PUBLIC,
    maxVotes: multiple ? 0 : 1,
  })
}
