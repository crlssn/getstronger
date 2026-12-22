import { describe, expect, it } from 'vitest'
import { DateTime } from 'luxon'

import { activityBucketFor, activityBucketLabelKey, activityBucketOrder } from './activityBuckets'
import { en, sv } from '@/i18n/messages'

const now = DateTime.fromISO('2026-08-09T12:00:00')

describe('activityBucketFor', () => {
  it.each([
    ['earlier today', now.minus({ hours: 3 }), 'today'],
    ['at the start of today', now.startOf('day'), 'today'],
    ['yesterday', now.minus({ days: 1 }), 'week'],
    ['seven days ago', now.minus({ days: 7 }), 'week'],
    ['eight days ago', now.minus({ days: 8 }), 'month'],
    ['twenty-nine days ago', now.minus({ days: 29 }), 'month'],
    ['thirty days ago', now.minus({ days: 30 }), 'revisit'],
    ['a year ago', now.minus({ years: 1 }), 'revisit'],
  ])('buckets %s as %s', (_label, performedAt, expected) => {
    expect(activityBucketFor(performedAt, now)).toBe(expected)
  })

  // The activity store reads only the last month, so no date is not "never".
  it('files a missing timestamp with the long-unused', () => {
    expect(activityBucketFor(undefined, now)).toBe('revisit')
  })

  it('files an invalid timestamp with the long-unused', () => {
    expect(activityBucketFor(DateTime.fromISO('nonsense'), now)).toBe('revisit')
  })

  it('does not let a late-evening session yesterday read as today', () => {
    const lateYesterday = now.minus({ days: 1 }).set({ hour: 23, minute: 59 })
    expect(activityBucketFor(lateYesterday, now)).toBe('week')
  })

  it('reads a future timestamp as today rather than falling through', () => {
    expect(activityBucketFor(now.plus({ hours: 2 }), now)).toBe('today')
  })

  it('names every bucket with a key present in both locales', () => {
    for (const bucket of activityBucketOrder) {
      const key = activityBucketLabelKey(bucket).replace('activity.', '')
      expect(en.activity).toHaveProperty(key)
      expect(sv.activity).toHaveProperty(key)
    }
  })
})
