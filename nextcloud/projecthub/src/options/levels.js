// The notification levels, shared by the Notifications page and the per-group menu.

// In Nextcloud (bell, Talk and Deck): notify.<id>.
export const LEVELS = [
  { value: 'all', label: 'All activity' },
  { value: 'mentions', label: 'Mentions & direct replies' },
  { value: 'off', label: 'Off' },
]

// Email: email.<id>, highest first. The server sends the levels each person may pick
// (`email.allowed`); active members and chairs never get the two lowest (spec §2.3).
export const EMAIL_LEVELS = [
  { value: 'immediate', label: 'Every update' },
  { value: 'digest', label: 'Daily summary' },
  { value: 'mentions', label: "Only when it's about me" },
  { value: 'off', label: 'No email' },
]

export const emailLabel = (value) => EMAIL_LEVELS.find((l) => l.value === value)?.label || ''

/** The levels a person may pick for one group, in display order. */
export function emailOptions(email) {
  const allowed = email?.allowed || []
  return EMAIL_LEVELS.filter((l) => allowed.includes(l.value))
}

const TIER_STATUS = {
  admin: "You're an admin",
  chair: 'You chair this group',
  active: "You're active here",
  observer: "You're observing",
}
export const tierStatus = (tier) => TIER_STATUS[tier] || ''

const TIER_DEFAULT = {
  admin: 'default for admins',
  chair: 'default for chairs',
  active: 'default for active members',
  observer: 'default for observers',
}

/**
 * The hint beside a group's email level: whether it is the tier default, the person's
 * own choice, or their choice raised to this tier's floor.
 */
export function emailHint(email) {
  if (!email) return ''
  if (email.source === 'clamped') {
    return `You chose ${emailLabel(email.override)}. ${email.tier === 'chair' ? 'Chairs' : 'Active members'} get at least a ${emailLabel(email.floor).toLowerCase()}.`
  }
  if (email.source === 'choice') return 'your choice'
  return TIER_DEFAULT[email.tier] || 'default'
}
