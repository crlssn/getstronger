import type { Exercise, Set } from '@/proto/api/v1/shared_pb'
import type { DropdownItem } from '@/types/dropdown'

import {
  BoltIcon,
  ChevronRightIcon,
  MapIcon,
  TrashIcon,
  TrophyIcon,
} from '@heroicons/react/24/outline'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router-dom'

import {
  consumeRequestError,
  consumeRequestNotFound,
  deleteExercise,
  getExercise,
  listSets,
} from '@/http/requests'
import { useAuthStore } from '@/stores/auth'
import { useConfirmationStore } from '@/stores/confirmation'
import { usePageTitleStore } from '@/stores/pageTitle'
import { useToastStore } from '@/stores/toasts'
import { useWorkoutStore } from '@/stores/workout'
import { AppButton } from '@/ui/components/AppButton'
import { AppChip } from '@/ui/components/AppChip'
import { AppErrorState } from '@/ui/components/AppErrorState'
import { AppLoadMore } from '@/ui/components/AppLoadMore'
import { AppOptionRow } from '@/ui/components/AppOptionRow'
import { AppInlineError } from '@/ui/components/AppInlineError'
import { AppSheet, SheetAction } from '@/ui/components/AppSheet'
import { AppSkeleton } from '@/ui/components/AppSkeleton'
import { DropdownButton } from '@/ui/components/DropdownButton'
import { PageNavAction } from '@/ui/components/PageNavAction'
import { ExerciseTags } from '@/ui/exercises/ExerciseTags'
import { ExerciseChart } from '@/ui/features/ExerciseChart'
import { appendPage } from '@/utils/appendPage'
import blurActiveElement from '@/utils/blurActiveElement'
import { formatTimestamp } from '@/utils/datetime'
import { formatExerciseSet, isDistanceTimeExercise } from '@/utils/exerciseMeasurements'
import { downSample } from '@/utils/exerciseTrend'
import { useActiveWorkout } from '@/utils/useActiveWorkout'
import { usePagination } from '@/utils/usePagination'
import { useLeave } from '@/utils/useLeave'
import styles from './ViewExercise.module.css'

// More points than a chart this size can show, and every one past them costs
// time without changing the shape.
const maxChartPoints = 60

/** One exercise: how it has trended, and every set ever logged against it. */
export const ViewExercise = () => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const leave = useLeave()
  const { id = '' } = useParams()

  const userId = useAuthStore((state) => state.userId)
  const { savedRoutineName, savedWorkout } = useActiveWorkout()
  const { hasMorePages, currentPageToken, setFromResponse } = usePagination()

  const [exercise, setExercise] = useState<Exercise>()
  const [sets, setSets] = useState<Set[]>([])
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [setsFailed, setSetsFailed] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()
  const [deleting, setDeleting] = useState(false)

  const fetchSets = useCallback(async () => {
    const response = await listSets([], [id], currentPageToken())
    setSetsFailed(!response)
    if (!response) return

    setSets((current) => appendPage(current, response.sets))
    setFromResponse(response.pagination)
  }, [id, currentPageToken, setFromResponse])

  const load = useCallback(async () => {
    const response = await getExercise(id)

    // A refusal, a server error and an unreachable backend all answer with
    // void, and only the first of the three means the exercise is gone.
    const gone = consumeRequestNotFound()
    setFailed(!response && !gone)
    if (response?.exercise) {
      setExercise(response.exercise)
      usePageTitleStore.getState().setPageTitle(response.exercise.name)
      await fetchSets()
    }
    setLoading(false)
  }, [id, fetchSets])

  useEffect(() => {
    const initialLoad = async () => {
      await load()
    }
    void initialLoad()
  }, [load])

  const onDeleteExercise = async () => {
    if (deleting) return
    setDeleting(true)

    setDeleteError(undefined)
    try {
      const response = await deleteExercise(id)

      // The sheet stays open on a failure: closing it to report one would
      // take the retry away with it.
      if (!response) {
        setDeleteError(consumeRequestError() ?? t('exercise.view.deleteFailed'))
        return
      }

      setDeleteDialogOpen(false)
      useToastStore.getState().success(t('exercise.view.deleted'))
      await leave('/exercises')
    } finally {
      setDeleting(false)
    }
  }

  const onStartQuickWorkout = async () => {
    if (!exercise) return

    // A quick workout replaces whatever is running, so an unfinished session is
    // never discarded without being named first.
    const activeRoutineID = savedWorkout?.[0]
    if (activeRoutineID) {
      const confirmed = await useConfirmationStore.getState().confirm({
        body: t('exercise.replaceWorkoutConfirmBody', { exercise: exercise.name }),
        confirmLabel: t('exercise.startQuickWorkout'),
        destructive: true,
        title: t('exercise.replaceWorkoutConfirmTitle', { workout: savedRoutineName }),
      })
      if (!confirmed) return

      useWorkoutStore.getState().removeWorkout(activeRoutineID)
    }

    useWorkoutStore.getState().startQuickWorkoutWithExercise(exercise)
    await navigate('/workouts/quick')
  }

  if (loading) return <AppSkeleton />
  if (failed) return <AppErrorState onRetry={() => void load()} />

  if (!exercise) {
    return (
      <section className={styles.emptyCard}>
        <h1>{t('exercise.unavailable')}</h1>
        <p>{t('exercise.view.unavailableBody')}</p>
        <AppButton type="link" colour="primary" width="auto" className="mt-4" to="/exercises">
          {t('exercise.view.viewExercises')}
        </AppButton>
      </section>
    )
  }

  const isOwner = userId === exercise.userId
  const recordable = isOwner && isDistanceTimeExercise(exercise)

  const exerciseActions: DropdownItem[] = [
    { href: `/exercises/${id}/edit`, title: t('exercise.edit') },
    {
      destructive: true,
      func: () => {
        // The menu item keeps focus otherwise, and the sheet opens behind it.
        blurActiveElement()
        setDeleteDialogOpen(true)
      },
      title: t('exercise.delete'),
    },
  ]

  return (
    <div className={styles.detail}>
      {/* Management stays out of the content flow: edit and delete live in the
          page header's overflow menu so the trend and history lead the page. */}
      {isOwner && (
        <PageNavAction>
          <DropdownButton label={t('exercise.view.actionsLabel')} items={exerciseActions} />
        </PageNavAction>
      )}

      <ExerciseTags tags={exercise.tags} />

      {/* Starting a run or a ride here means recording it: its distance and
          its time are what a route measures, and nobody types those in while
          they are moving. Everything else starts as a quick workout. */}
      {isOwner && (
        <AppOptionRow
          className={styles.startQuickCard}
          leading={
            <span className={styles.startQuickIcon}>
              {recordable ? <MapIcon aria-hidden="true" /> : <BoltIcon aria-hidden="true" />}
            </span>
          }
          trailing={<ChevronRightIcon className={styles.startQuickChevron} aria-hidden="true" />}
          onClick={() =>
            void (recordable ? navigate(`/record?exercise=${id}`) : onStartQuickWorkout())
          }
        >
          <strong>{recordable ? t('record.title') : t('exercise.startQuickWorkout')}</strong>
          <small>
            {recordable
              ? t('record.exerciseBody', { name: exercise.name })
              : t('exercise.startQuickWorkoutBody', { name: exercise.name })}
          </small>
        </AppOptionRow>
      )}

      {deleteDialogOpen && (
        <AppSheet
          title={t('exercise.view.deleteTitle', { name: exercise.name })}
          body={t('exercise.view.deleteBody')}
          onClose={() => setDeleteDialogOpen(false)}
          actions={
            <>
              <SheetAction
                tone="danger"
                disabled={deleting}
                onClick={() => void onDeleteExercise()}
              >
                <TrashIcon aria-hidden="true" /> {t('exercise.delete')}
              </SheetAction>
              <SheetAction tone="tertiary" onClick={() => setDeleteDialogOpen(false)}>
                {t('common.cancel')}
              </SheetAction>
            </>
          }
        >
          {deleteError && <AppInlineError>{deleteError}</AppInlineError>}
        </AppSheet>
      )}

      {sets.length > 0 && (
        <section className={styles.chartCard}>
          <h2 className={styles.chartTitle}>{t('exercise.trend')}</h2>
          <ExerciseChart sets={downSample(sets, maxChartPoints)} exercise={exercise} />
        </section>
      )}

      <section className={styles.setsCard}>
        <header>
          <div>
            <h2>{t('exercise.loggedSets')}</h2>
          </div>
          {/* A count of zero is a claim a failed request cannot make. */}
          {(!setsFailed || sets.length > 0) && <span>{sets.length}</span>}
        </header>

        {sets.length > 0 ? (
          <div className={styles.setList}>
            {sets.map((set) => (
              <Link key={set.id} to={`/workouts/${set.metadata?.workoutId}`}>
                <span className={styles.setCopy}>
                  <strong>{formatExerciseSet(set, exercise)}</strong>
                  <small>{formatTimestamp(set.metadata?.createdAt)}</small>
                </span>
                {set.metadata?.personalBest && (
                  <AppChip tone="record">
                    <TrophyIcon aria-hidden="true" /> {t('exercise.view.prPill')}
                  </AppChip>
                )}
                <ChevronRightIcon aria-hidden="true" />
              </Link>
            ))}
          </div>
        ) : setsFailed ? (
          <AppErrorState onRetry={() => void fetchSets()} />
        ) : (
          <p className={styles.emptyCopy}>{t('exercise.view.emptyHistory')}</p>
        )}

        {setsFailed && sets.length > 0 ? (
          <AppErrorState compact className={styles.setsError} onRetry={() => void fetchSets()} />
        ) : (
          hasMorePages && (
            <AppLoadMore label={t('exercise.view.loadMoreSets')} onFetch={() => void fetchSets()} />
          )
        )}
      </section>
    </div>
  )
}
