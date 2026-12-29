import { BoltIcon } from '@heroicons/react/24/outline'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router-dom'

import { vibrateRestOver } from '@/native/haptics'
import { hidesTabBarPath, isFocusedShellPath } from '@/router/routes'
import { useWorkoutStore } from '@/stores/workout'
import { AppButton } from '@/ui/components/AppButton'
import { cn } from '@/ui/cn'
import { isEditingText } from '@/utils/isEditingText'
import { isFinalCountdown, restLabel, restProgress, restRemainingSeconds } from '@/utils/restTimer'
import { useActiveWorkout } from '@/utils/useActiveWorkout'
import styles from './AppRestTimerBanner.module.css'

/**
 * The rest countdown, carried across the app while a workout is paused.
 *
 * It is not shown on the workout screens themselves, which run their own
 * timer; this is what lets the user leave the session to look something up and
 * still be called back when the rest is over. Called back means taken there,
 * except from a form: leaving one discards what was typed, so the banner says
 * the rest is over and leaves the going to them.
 */
export const AppRestTimerBanner = () => {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const navigate = useNavigate()

  const { savedHref, savedWorkout } = useActiveWorkout()
  const [now, setNow] = useState(() => Date.now())

  const workoutId = savedWorkout?.[0]
  const endsAt = Date.parse(savedWorkout?.[1].restTimerEndsAt ?? '')
  const endsAtMs = Number.isNaN(endsAt) ? undefined : endsAt
  const totalSeconds = savedWorkout?.[1].restTimerTotalSeconds ?? 0

  const remaining = restRemainingSeconds(now, endsAtMs)
  const away = !isFocusedShellPath(pathname)
  const onForm = hidesTabBarPath(pathname)

  // The workout whose rest ended over a form, until the athlete is back in it.
  const [restOverId, setRestOverId] = useState<string>()
  if (restOverId && (!away || remaining > 0 || restOverId !== workoutId)) setRestOverId(undefined)

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])

  // Each timer is retired once. Without the guard the effect would fire again
  // on every tick after expiry, and navigate the user back repeatedly.
  const retired = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (!endsAtMs || !workoutId) return
    if (restRemainingSeconds(now, endsAtMs) > 0) return
    if (retired.current === endsAtMs) return

    retired.current = endsAtMs
    useWorkoutStore.getState().setRestTimer(workoutId)
    vibrateRestOver(endsAtMs)
    if (!away) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- once per rest, on what has focus as it ends
    if (onForm || isEditingText()) setRestOverId(workoutId)
    else void navigate(savedHref)
  }, [now, endsAtMs, workoutId, away, onForm, savedHref, navigate])

  if (!away) return null

  const goToWorkout = (
    <AppButton type="link" colour="ghost" size="sm" width="auto" to={savedHref}>
      <BoltIcon className="size-5" aria-hidden="true" /> {t('workout.goToWorkout')}
    </AppButton>
  )

  if (restOverId) {
    return (
      <section className={styles.restBanner} aria-label={t('workout.restOverTitle')}>
        <div className={styles.restBannerInner}>
          <div className={styles.restRow}>
            <p className={styles.restOver} role="status">
              {t('workout.restOverTitle')}
            </p>
            {goToWorkout}
          </div>
        </div>
      </section>
    )
  }

  if (remaining <= 0) return null

  const label = restLabel(remaining)

  return (
    <section
      className={cn(styles.restBanner, isFinalCountdown(remaining) && styles.final)}
      aria-label={`${t('workout.restTimer')}: ${label}`}
    >
      <div className={styles.restBannerInner}>
        <div className={styles.restRow}>
          {/* The label is in the section's aria-label; repeating it here
              would re-announce every second. The digits stand alone — the way
              back beside them already says what the bar is. */}
          <p className={styles.restCopy}>
            <strong aria-hidden="true">{label}</strong>
          </p>
          {goToWorkout}
        </div>
        <div className={styles.restProgress} aria-hidden="true">
          <span style={{ width: restProgress(remaining, totalSeconds) }} />
        </div>
      </div>
    </section>
  )
}
