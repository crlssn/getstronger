import type { DistanceUnit, WeightUnit } from '@/proto/api/v1/shared_pb'
import type { Workout } from '@/proto/api/v1/workout_service_pb'
import { AppIconButton } from '@/ui/components/AppIconButton'
import { AppTextarea } from '@/ui/components/AppTextarea'
import type { Timestamp } from '@bufbuild/protobuf/wkt'

import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Bars3Icon } from '@heroicons/react/24/outline'
import { DateTime } from 'luxon'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'

import { consumeRequestError, getWorkout, updateWorkout } from '@/http/requests'
import { SetSchema } from '@/proto/api/v1/shared_pb'
import { useToastStore } from '@/stores/toasts'
import { useAuthStore } from '@/stores/auth'
import { usePageTitleStore } from '@/stores/pageTitle'
import { AppButton } from '@/ui/components/AppButton'
import { AppEmptyState } from '@/ui/components/AppEmptyState'
import { AppErrorState } from '@/ui/components/AppErrorState'
import { AppFormFooter } from '@/ui/components/AppFormFooter'
import { PageNavAction } from '@/ui/components/PageNavAction'
import { AppDatetimeField } from '@/ui/components/AppDatetimeField'
import { AppOptionalAction } from '@/ui/components/AppOptionalAction'
import { AppSkeleton } from '@/ui/components/AppSkeleton'
import { ExerciseTags } from '@/ui/exercises/ExerciseTags'
import { SetTable } from '@/ui/workouts/SetTable'
import { convertDistance, normalizeDistanceUnit } from '@/utils/distanceUnits'
import { isExerciseSetComplete } from '@/utils/exerciseMeasurements'
import { useSortable } from '@/utils/useSortable'
import { convertWeight, normalizeWeightUnit } from '@/utils/weightUnits'
import { incompleteSetCount } from '@/utils/workoutSession'
import { useLeave } from '@/utils/useLeave'
import styles from './EditWorkout.module.css'

const localInput = "yyyy-MM-dd'T'HH:mm"

type EditedSet = Workout['exerciseSets'][number]['sets'][number]

// Absent, not zero: absent is what tells a row nobody has filled in from one
// holding a real 0, and every proto scalar defaults to the latter.
const unmeasured: Partial<EditedSet> = {
  weight: undefined,
  reps: undefined,
  distance: undefined,
  durationSeconds: undefined,
}

/**
 * A row to type into, carrying the units and nothing else.
 *
 * A set built straight from the schema arrives reading "0 reps" — a value the
 * save has to refuse rather than the empty row somebody just asked for. The
 * session's store starts one the same way, measurements absent until typed.
 */
const blankSet = (weightUnit: WeightUnit, distanceUnit: DistanceUnit): EditedSet => ({
  ...create(SetSchema, { weightUnit, distanceUnit }),
  ...unmeasured,
})

/**
 * The row back as a whole message, absent measurements zero again.
 *
 * The wire has no absent: encoding a scalar left `undefined` throws before the
 * request leaves the browser. `create` fills in what the init leaves out, but
 * hands a message back untouched, so the type name comes off first.
 */
const measuredSet = ({ $typeName: _, ...fields }: EditedSet): EditedSet => create(SetSchema, fields)

/**
 * The set re-expressed in the athlete's current units, so one form reads one
 * unit. A set with no unit predates the field and is only tagged, as a live
 * draft's is in `syncWeightUnits`.
 */
const inUnits = (set: EditedSet, weightUnit: WeightUnit, distanceUnit: DistanceUnit) => ({
  ...set,
  weight: set.weightUnit ? convertWeight(set.weight, set.weightUnit, weightUnit) : set.weight,
  weightUnit,
  distance: set.distanceUnit
    ? convertDistance(set.distance, set.distanceUnit, distanceUnit)
    : set.distance,
  distanceUnit,
})

const toLocalInput = (timestamp: Timestamp | undefined) =>
  timestamp
    ? DateTime.fromSeconds(Number(timestamp.seconds)).toFormat(localInput)
    : DateTime.now().toFormat(localInput)

/** Corrects a finished workout: its sets, when it ran, and the note on it. */
export const EditWorkout = () => {
  const { t } = useTranslation()
  const leave = useLeave()
  const { id = '' } = useParams()

  const [workout, setWorkout] = useState<Workout>()
  const [failed, setFailed] = useState(false)
  const [forbidden, setForbidden] = useState(false)
  const [saveError, setSaveError] = useState<string>()

  const load = useCallback(async () => {
    const res = await getWorkout(id)
    if (!res) {
      setFailed(true)
      return
    }

    // Editing someone else's workout is refused here as well as by the API,
    // so the form is never shown for one. The refusal renders in place rather
    // than toasting over a navigation.
    if (res.workout?.user?.id !== useAuthStore.getState().userId) {
      setForbidden(true)
      return
    }

    const weightUnit = normalizeWeightUnit(res.workout.user?.weightUnit)
    const distanceUnit = normalizeDistanceUnit(res.workout.user?.distanceUnit)
    setFailed(false)
    setWorkout({
      ...res.workout,
      exerciseSets: res.workout.exerciseSets.map((exerciseSet) => ({
        ...exerciseSet,
        sets: exerciseSet.sets.map((set) => inUnits(set, weightUnit, distanceUnit)),
      })),
    })
    usePageTitleStore.getState().setPageTitle(res.workout.name)
  }, [id])

  useEffect(() => {
    const initialLoad = async () => {
      await load()
    }
    void initialLoad()
  }, [load])

  const onSubmit = async () => {
    if (!workout) return
    setSaveError(undefined)

    // A set that was started and left incomplete is refused, the way the
    // session screen refuses to finish on one. Dropping it instead deleted
    // training that is still on screen, under a toast saying the save worked:
    // `required` is satisfied by any non-empty field, so 0 reps and 2.5 reps
    // reached the filter below and were quietly taken out by it.
    const partial = incompleteSetCount(
      workout.exerciseSets.flatMap((exerciseSet) =>
        exerciseSet.exercise ? [{ exercise: exerciseSet.exercise, sets: exerciseSet.sets }] : [],
      ),
    )
    if (partial > 0) {
      setSaveError(t('workout.completePartialSets', { count: partial }))
      return
    }

    // What is left is either complete or a row nobody put anything in, so the
    // filter now only ever drops the empty ones — and an exercise with nothing
    // left in it goes with them.
    const exerciseSets = workout.exerciseSets
      .map((exerciseSet) => ({
        ...exerciseSet,
        sets: exerciseSet.sets
          .filter((set) => isExerciseSetComplete(set, exerciseSet.exercise))
          .map(measuredSet),
      }))
      .filter((exerciseSet) => exerciseSet.sets.length > 0)

    const res = await updateWorkout({ ...workout, exerciseSets })
    if (!res) {
      setSaveError(consumeRequestError() ?? t('common.somethingWentWrong'))
      return
    }

    useToastStore.getState().success(t('workout.edit.updated'))
    await leave(`/workouts/${workout.id}`)
  }

  const updateSets = (
    exerciseIndex: number,
    change: (
      sets: Workout['exerciseSets'][number]['sets'],
    ) => Workout['exerciseSets'][number]['sets'],
  ) =>
    setWorkout((current) => {
      if (!current) return current

      const exerciseSets = current.exerciseSets.map((exerciseSet, index) =>
        index === exerciseIndex ? { ...exerciseSet, sets: change(exerciseSet.sets) } : exerciseSet,
      )
      return { ...current, exerciseSets }
    })

  const moveExercise = (from: number, to: number) =>
    setWorkout((current) => {
      if (!current) return current
      if (to < 0 || to >= current.exerciseSets.length) return current

      const exerciseSets = [...current.exerciseSets]
      const [moved] = exerciseSets.splice(from, 1)
      if (moved) exerciseSets.splice(to, 0, moved)
      return { ...current, exerciseSets }
    })

  // The same handle every other reorderable list in the app uses, dragged or
  // moved with the arrow keys. A pair of chevrons on the section header was a
  // third way of saying "this can move".
  const order = useSortable<HTMLOListElement>(
    {
      handle: `.${styles.dragHandle}`,
      ghostClass: styles.sortableGhost,
      dragClass: styles.sortableDrag,
      animation: 150,
      onReorder: moveExercise,
    },
    (workout?.exerciseSets.length ?? 0) > 1,
  )

  // The form is only mounted with the workout in hand, so without this the
  // screen keeps pulsating at a fetch that is never coming back.
  if (forbidden) {
    return (
      <AppEmptyState
        title={t('workout.edit.noPermission')}
        action={{ label: t('nav.home'), to: '/home' }}
      />
    )
  }
  if (failed) return <AppErrorState onRetry={() => void load()} />
  if (!workout) return <AppSkeleton />

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void onSubmit()
      }}
    >
      <ol ref={order}>
        {workout.exerciseSets.map((exerciseSet, exerciseIndex) => (
          <li key={exerciseSet.exercise?.id}>
            <div className={styles.exerciseHeading}>
              <div>
                <h2>{exerciseSet.exercise?.name}</h2>
                <ExerciseTags compact tags={exerciseSet.exercise?.tags} />
              </div>
              <div className={styles.moveActions}>
                <AppIconButton
                  className={styles.dragHandle}
                  icon={Bars3Icon}
                  label={t('training.planForm.reorder', { name: exerciseSet.exercise?.name })}
                />
              </div>
            </div>

            {/* The same table the session was logged in. It used to be a
              stacked block per set — "SET 1" over a labelled Weight and a
              labelled Reps — at roughly three times the height, which made
              correcting a workout a screen nobody recognised. */}
            <div className={styles.setTable}>
              {exerciseSet.exercise && (
                <SetTable
                  distanceUnit={normalizeDistanceUnit(workout.user?.distanceUnit)}
                  exercise={exerciseSet.exercise}
                  mode="edit"
                  sets={exerciseSet.sets}
                  weightUnit={normalizeWeightUnit(workout.user?.weightUnit)}
                  onChange={(setIndex, changes) =>
                    updateSets(exerciseIndex, (sets) =>
                      sets.map((candidate, index) =>
                        index === setIndex ? { ...candidate, ...changes } : candidate,
                      ),
                    )
                  }
                  onRemove={(setIndex) =>
                    updateSets(exerciseIndex, (sets) =>
                      sets.filter((_, index) => index !== setIndex),
                    )
                  }
                />
              )}

              <AppOptionalAction
                label={t('workout.edit.addSet')}
                onClick={() =>
                  updateSets(exerciseIndex, (sets) => [
                    ...sets,
                    blankSet(
                      normalizeWeightUnit(workout.user?.weightUnit),
                      normalizeDistanceUnit(workout.user?.distanceUnit),
                    ),
                  ])
                }
              />
            </div>
          </li>
        ))}
      </ol>

      {/* The app's own date form with the platform picker behind it, not the
          browser-default datetime row — under the same group label the
          profile's preference cards carry, clear of the sets above. */}
      <section className={styles.timeGroup}>
        <h2>{t('workout.edit.timeSection')}</h2>
        <AppDatetimeField
          label={t('workout.edit.startTime')}
          model={toLocalInput(workout.startedAt)}
          required
          onUpdate={(value) =>
            setWorkout((current) =>
              current
                ? { ...current, startedAt: timestampFromDate(DateTime.fromISO(value).toJSDate()) }
                : current,
            )
          }
        />

        <AppDatetimeField
          label={t('workout.edit.endTime')}
          model={toLocalInput(workout.finishedAt)}
          required
          onUpdate={(value) =>
            setWorkout((current) =>
              current
                ? { ...current, finishedAt: timestampFromDate(DateTime.fromISO(value).toJSDate()) }
                : current,
            )
          }
        />
      </section>

      <AppTextarea
        autosize
        aria-label={t('workout.edit.note')}
        className={styles.note}
        placeholder={t('workout.notePlaceholder')}
        rows={3}
        value={workout.note}
        onChange={(event) =>
          setWorkout((current) => (current ? { ...current, note: event.target.value } : current))
        }
      />

      {/* The way out sits in the top nav, in the same spot Notifications
          keeps Mark all read, leaving the pinned bar to the save alone. */}
      <PageNavAction>
        <AppButton type="link" to={`/workouts/${workout.id}`} colour="ghost" size="sm" width="auto">
          {t('common.cancel')}
        </AppButton>
      </PageNavAction>

      <AppFormFooter error={saveError}>
        <AppButton type="submit" colour="primary" size="lg">
          {t('common.saveChanges')}
        </AppButton>
      </AppFormFooter>
    </form>
  )
}
