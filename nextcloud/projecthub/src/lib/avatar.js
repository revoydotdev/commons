import { generateUrl } from '@nextcloud/router'

// Nextcloud avatar route. Pass the pixel size you need at the device ratio
// (e.g. 72 for a 36px slot) so the image stays sharp on retina screens.
export function avatarUrl(uid, size = 72) {
  return generateUrl('/avatar/{userId}/{size}', { userId: uid, size })
}
