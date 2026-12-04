import type { User } from '@/proto/api/v1/shared_pb'
import type { Workout } from '@/proto/api/v1/workout_service_pb'
import type { DropdownItem } from '@/types/dropdown'

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Outlet, useParams } from 'react-router-dom'

import {
  consumeRequestError,
  followUser,
  getUser,
  listWorkouts,
  unfollowUser,
} from '@/http/requests'
import posthog from '@/posthog'
import { useAuthStore } from '@/stores/auth'
import { usePageTitleStore } from '@/stores/pageTitle'
import { usePreferencesStore } from '@/stores/preferences'
import { AppButton } from '@/ui/components/AppButton'
import { AppInlineError } from '@/ui/components/AppInlineError'
import { AppCard } from '@/ui/components/AppCard'
import { AppErrorState } from '@/ui/components/AppErrorState'
import { AppSegmentedNav } from '@/ui/components/AppSegmented'
import { AppSkeleton } from '@/ui/components/AppSkeleton'
import { DropdownButton } from '@/ui/components/DropdownButton'
import { PageNavAction } from '@/ui/components/PageNavAction'
import { WorkoutChart } from '@/ui/features/WorkoutChart'
import { totalVolume, volumeSeries } from '@/utils/dailyVolume'
import { formatWeightIn } from '@/utils/exerciseMeasurements'
import styles from './UserView.module.css'

/**
 * Someone's profile: who they are, how they are training, and four tabs of
 * detail rendered by the nested route below.
 */
export const UserView = () => {
  const { t } = useTranslation()
  const { id = '' } = useParams()
  const signedInUserId = useAuthStore((state) => state.userId)
  // Someone else's volume, read in the viewer's own unit.
  const weightUnit = usePreferencesStore((state) => state.weightUnit)

  const [user, setUser] = useState<User>()
  const [failed, setFailed] = useState(false)
  const [workouts, setWorkouts] = useState<Workout[]>([])

  const fetchUser = useCallback(async () => {
    const res = await getUser(id)
    if (res?.user) setUser(res.user)
    return res?.user
  }, [id])

  const load = useCallback(async () => {
    // Cleared first so the previous profile's chart is never shown under the
    // next profile's name while its fetch is in flight.
    setWorkouts([])
    setUser(undefined)
    setFailed(false)

    const loaded = await fetchUser()
    // A profile that did not load is a failed fetch, not one still loading:
    // the placeholder used to pulse for good with nothing offering to ask again.
    if (!loaded) {
      setFailed(true)
      return
    }

    // Not "Me": that is the tab, and this is the page other people see. Two
    // screens with one name left no way to tell from the header which of
    // them you were looking at.
    usePageTitleStore
      .getState()
      .setPageTitle(loaded.id === signedInUserId ? t('profile.publicProfileTitle') : loaded.name)

    // Only the most recent workouts, which is all the chart plots.
    const res = await listWorkouts([loaded.id], new Uint8Array(0))
    if (res) setWorkouts(res.workouts)
  }, [fetchUser, signedInUserId, t])

  useEffect(() => {
    const initialLoad = async () => {
      await load()
    }
    void initialLoad()
  }, [load])

  const [actionError, setActionError] = useState<string>()

  const notMe = Boolean(user?.id) && user?.id !== signedInUserId

  const onFollow = async () => {
    setActionError(undefined)
    const response = await followUser(id)
    if (!response) {
      setActionError(consumeRequestError() ?? t('common.somethingWentWrong'))
      return
    }
    posthog.capture('user_followed')
    await fetchUser()
  }

  const profileActions: DropdownItem[] = [
    {
      destructive: true,
      func: async () => {
        setActionError(undefined)
        const response = await unfollowUser(id)
        if (!response) {
          setActionError(consumeRequestError() ?? t('common.somethingWentWrong'))
          return
        }
        posthog.capture('user_unfollowed')
        await fetchUser()
      },
      title: t('profile.unfollow', { name: user?.name }),
    },
  ]

  const tabs = [
    { href: `/users/${id}`, name: t('common.workouts') },
    { href: `/users/${id}/personal-bests`, name: t('profile.personalBests') },
    { href: `/users/${id}/follows`, name: t('profile.follows') },
    { href: `/users/${id}/followers`, name: t('profile.followers') },
  ]

  // Nothing below is about anyone until the profile is: the tabs, the trend and
  // the section they open all take their name and their data from it.
  if (failed) return <AppErrorState onRetry={() => void load()} />

  return (
    <>
      {notMe &&
        (user?.followed ? (
          <PageNavAction>
            <DropdownButton label={t('profile.actionsLabel')} items={profileActions} />
          </PageNavAction>
        ) : (
          <div className={styles.profileAction}>
            <AppButton colour="primary" type="button" onClick={() => void onFollow()}>
              {t('profile.follow', { name: user?.name })}
            </AppButton>
          </div>
        ))}

      {actionError && <AppInlineError>{actionError}</AppInlineError>}

      {/* Two points is the fewest that can show a direction. */}
      {/* The chart decides what it can honestly draw: a figure under three
          points, bars above. */}
      {workouts.length > 0 && (
        <AppCard className={styles.trendCard}>
          <h2>{t('profile.trend')}</h2>
          {/* The number the card exists for, big in the header rather than
              floating in the plot. */}
          <p className={styles.trendTotal}>{formatWeightIn(totalVolume(workouts), weightUnit)}</p>
          <WorkoutChart series={volumeSeries(workouts)} />
        </AppCard>
      )}

      {user ? (
        <AppSegmentedNav
          className={styles.profileTabs}
          label={t('profile.sectionsAria')}
          links={tabs.map((tab) => ({ label: tab.name, to: tab.href }))}
        />
      ) : (
        <AppSkeleton className={styles.profileTabs} />
      )}

      <Outlet />
    </>
  )
}
