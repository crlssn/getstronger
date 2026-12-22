const unitSeconds = [1, 60, 3600]

/**
 * Reads a typed duration as seconds, or `undefined` for an empty field.
 *
 * Two forms are accepted. With colons it is m:ss or h:mm:ss. Without one, bare
 * digits fill in from the right like a stopwatch: "45" is 45 seconds, "130" is
 * 1:30 and "10500" is 1:05:00 — treating them as raw seconds ("130" = 2:10)
 * surprises anyone who typed what they read off a timer. In both forms 60 or
 * more seconds or minutes carry into the next unit.
 *
 * Anything unreadable returns `fallback`, so a half-typed value never wipes the
 * number that was already there.
 */
export const parseDuration = (raw: string, fallback?: number): number | undefined => {
  const value = raw.trim()
  if (!value) return undefined

  if (value.includes(':')) {
    const parts = value.split(':').map((part) => Number(part || 0))
    const unreadable =
      parts.length > unitSeconds.length || parts.some((part) => !Number.isFinite(part) || part < 0)
    if (unreadable) return fallback

    return Math.round(toSeconds(parts))
  }

  const digits = value.replace(/\D/g, '')
  if (!digits) return fallback

  return toSeconds(
    [digits.slice(0, -4), digits.slice(-4, -2), digits.slice(-2)].map((part) => Number(part || 0)),
  )
}

/** Sums parts ordered largest unit first, the last part being seconds. */
const toSeconds = (parts: number[]) =>
  parts.reduceRight((total, part, index) => total + part * unitSeconds[parts.length - 1 - index], 0)
