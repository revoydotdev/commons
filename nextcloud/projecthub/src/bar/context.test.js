import { describe, expect, it } from 'vitest'
import { refFromLocation } from './context.js'

describe('refFromLocation', () => {
  it('collectives: id is the numeric suffix of the first segment', () => {
    expect(refFromLocation('/apps/collectives/Demo-Project-1/Roadmap-151')).toEqual({ app: 'collectives', ref: '1' })
    expect(refFromLocation('/index.php/apps/collectives/Second-Project-22')).toEqual({ app: 'collectives', ref: '22' })
    expect(refFromLocation('/apps/collectives/')).toBeNull()
  })
  it('talk: room token from /call/<token>', () => {
    expect(refFromLocation('/call/pq3v4u47')).toEqual({ app: 'spreed', ref: 'pq3v4u47' })
  })
  it('files: directory from ?dir=', () => {
    expect(refFromLocation('/apps/files/files/151', '?dir=/Demo%20Project&openfile=true')).toEqual({ app: 'files', ref: '/Demo Project' })
    expect(refFromLocation('/apps/files/files', '')).toBeNull()
    expect(refFromLocation('/apps/files/files', '?dir=/')).toBeNull()
  })
  it('anything else has no context', () => {
    expect(refFromLocation('/apps/dashboard/')).toBeNull()
  })
})
