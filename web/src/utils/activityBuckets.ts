import { DateTime } from 'luxon'

export type ActivityBucket = 'today' | 'week' | 'month' | 'revisit'

/** Ordered most-recent first; render groups in this order. */
export const activityBucketOrder: ActivityBucket[] = ['today', 'week', 'month', 'revisit']

export const activityBucketLabelKey = (bucket: ActivityBucket) => `activity.${bucket}`

/**
 * Buckets a last-performed timestamp for grouping.
 *
 * Boundaries are calendar-day based so "today" means today, not the last 24
 * hours. Anything unused for 30 days joins the untried: the activity store
 * reads only the last month, so a missing date does not mean never performed.
 */
export const activityBucketFor = (
  performedAt: DateTime | undefined,
  now: DateTime = DateTime.now(),
): ActivityBucket => {
  if (!performedAt?.isValid) return 'revisit'

  const daysAgo = now.startOf('day').diff(performedAt.startOf('day'), 'days').days

  // Future timestamps (clock skew) read as today rather than falling through.
  if (daysAgo <= 0) return 'today'
  if (daysAgo <= 7) return 'week'
  if (daysAgo < 30) return 'month'
  return 'revisit'
}
