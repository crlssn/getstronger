import type { Routine, RoutineExercise } from '@/proto/api/v1/routine_service_pb'
import type { Exercise, ExerciseSets } from '@/proto/api/v1/shared_pb'

import { RoutineGroupMode } from '@/proto/api/v1/shared_pb'

import {
  Bars3Icon,
  ClockIcon,
  PencilIcon,
  PlayIcon,
  StarIcon,
  TrashIcon,
} from '@heroicons/react/24/outline'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'

import {
  consumeRequestError,
  deleteRoutine,
  getPreviousWorkoutSets,
  getRoutine,
  updateExerciseOrder,
} from '@/http/requests'
import { useConfirmationStore } from '@/stores/confirmation'
import { useDashboardStore } from '@/stores/dashboard'
import { usePreferencesStore } from '@/stores/preferences'
import { usePageTitleStore } from '@/stores/pageTitle'
import { useToastStore } from '@/stores/toasts'
import { AppButton } from '@/ui/components/AppButton'
import { AppErrorState } from '@/ui/components/AppErrorState'
import { AppInlineError } from '@/ui/components/AppInlineError'
import { AppIconButton } from '@/ui/components/AppIconButton'
import { AppSkeleton } from '@/ui/components/AppSkeleton'
import { ExerciseTags } from '@/ui/exercises/ExerciseTags'
import { formatExerciseSet } from '@/utils/exerciseMeasurements'
import { groupLetter, groupRole } from '@/utils/routineGroups'
import { prescribedFromRoutine, prescribes, prescriptionOf } from '@/utils/routinePrescription'
import { intervalPartBadge, intervalPartNote, intervalPartTitle } from '@/ui/routines/intervalParts'
import { useSortable } from '@/utils/useSortable'
import { useLeave } from '@/utils/useLeave'
import styles from './ViewRoutine.module.css'

/**
 * The block entry behind row `index` of a single-block routine. A drag reorders
 * the rows and not the block, so the nth occurrence of an exercise is matched
 * rather than the nth entry.
 */
const prescribedAt = (
  exercises: Exercise[],
  entries: RoutineExercise[],
  index: number,
): RoutineExercise | undefined => {
  const id = exercises[index]?.id
  const occurrence = exercises.slice(0, index).filter((exercise) => exercise.id === id).length
  return entries.filter((entry) => entry.exercise?.id === id)[occurrence]
}

// Matches the estimate on the home screen's up-next card.
const minutesPerExercise = 8
const minimumEstimatedMinutes = 30

/** One routine: what is in it, in what order, and what to do with it. */
export const ViewRoutine = () => {
  const { t } = useTranslation()
  const distanceUnit = usePreferencesStore((state) => state.distanceUnit)
  const leave = useLeave()
  const { id = '' } = useParams()

  const preferredRoutineId = useDashboardStore((state) => state.preferredRoutineId)

  const [routine, setRoutine] = useState<Routine>()
  const [previousSets, setPreviousSets] = useState<ExerciseSets[]>([])
  const [loading, setLoading] = useState(true)
  const [deleteError, setDeleteError] = useState<string>()

  const load = useCallback(async () => {
    const response = await getRoutine(id)
    setRoutine(response?.routine)
    usePageTitleStore.getState().setPageTitle(response?.routine?.name ?? t('common.routine'))
    setLoading(false)

    if (!response?.routine) return

    const previous = await getPreviousWorkoutSets(
      response.routine.exercises.map((exercise) => exercise.id),
    )
    if (previous) setPreviousSets(previous.exerciseSets)
  }, [id, t])

  useEffect(() => {
    const initialLoad = async () => {
      await load()
    }
    void initialLoad()
  }, [load])

  // A routine that is more than one plain block is rearranged on the edit
  // screen: dragging a row here knows nothing about which group it lands in.
  const groups = routine?.groups ?? []
  const grouped =
    groups.length > 1 || groups.some((group) => group.mode === RoutineGroupMode.CIRCUIT)

  // SortableJS moves the rows itself; the state is reordered to match so React
  // renders the same order it is already looking at.
  const list = useSortable<HTMLOListElement>(
    {
      handle: `.${styles.dragHandle}`,
      ghostClass: styles.sortableGhost,
      dragClass: styles.sortableDrag,
      // The request is made here rather than inside the state updater, which
      // React is free to run more than once.
      onReorder: (from, to) => {
        if (!routine) return

        const exercises = [...routine.exercises]
        const [moved] = exercises.splice(from, 1)
        if (moved) exercises.splice(to, 0, moved)

        setRoutine({ ...routine, exercises })
        void updateExerciseOrder(
          routine.id,
          exercises.map((exercise) => exercise.id),
        )
      },
    },
    Boolean(routine) && !grouped,
  )

  // Ten rows of Plank / Rows / Rows with no numbers on them is a list nobody
  // can scan, and two routines both called Arms are indistinguishable until you
  // open them. What someone is looking for here is the load, so the row carries
  // it.
  const lastSession = (exerciseId: string) => {
    const entry = previousSets.find((previous) => previous.exercise?.id === exerciseId)
    const sets = entry?.sets ?? []
    if (!sets.length) return ''

    const heaviest = sets.reduce((top, set) =>
      Number(set.weight) > Number(top.weight) ? set : top,
    )
    return t('routine.view.lastSession', {
      sets: t('workout.setsCompact', { count: sets.length }),
      value: formatExerciseSet(heaviest, entry?.exercise),
    })
  }

  const makeUpNext = async () => {
    if (!routine) return
    await useDashboardStore.getState().selectRoutine(routine.id)
    useToastStore.getState().success(t('routine.upNextToast', { name: routine.name }))
  }

  const onDeleteRoutine = async () => {
    if (!routine) return

    const confirmed = await useConfirmationStore.getState().confirm({
      body: t('routine.deleteConfirmBody'),
      confirmLabel: t('common.delete'),
      destructive: true,
      title: t('routine.deleteConfirmTitle', { name: routine.name }),
    })
    if (!confirmed) return

    setDeleteError(undefined)
    const response = await deleteRoutine(routine.id)
    if (!response) {
      setDeleteError(consumeRequestError() ?? t('routine.deleteFailed'))
      return
    }

    useToastStore.getState().success(t('routine.deleted'))
    await leave('/routines')
  }

  if (loading) return <AppSkeleton />

  // A routine that did not load is a failed fetch, not a blank routine: the
  // page used to render nothing under the title, with no way to ask again.
  if (!routine) return <AppErrorState onRetry={() => void load()} />

  const exerciseRow = (
    exercise: Exercise,
    index: number,
    draggable: boolean,
    key = '',
    prescribed?: RoutineExercise,
  ) => {
    const summary = lastSession(exercise.id)
    // What the routine asks for, said before what last happened: one is the
    // plan and the other is the history, and the plan is why this row is here.
    // A routine saved before it could prescribe says nothing, and nothing is
    // what the row then shows.
    const prescription =
      prescribed && prescribes(prescribed)
        ? prescriptionOf(prescribedFromRoutine(prescribed), t, distanceUnit)
        : undefined

    return (
      <li key={key || exercise.id} data-id={exercise.id}>
        <span className={styles.number}>{index + 1}</span>
        <span className={styles.exerciseCopy}>
          <strong>{exercise.name}</strong>
          {prescription && (
            <small className={styles.prescription}>
              {prescription.caption} · {prescription.value}
            </small>
          )}
          {summary ? <small>{summary}</small> : <ExerciseTags compact tags={exercise.tags} />}
        </span>
        {draggable && (
          <AppIconButton
            className={styles.dragHandle}
            icon={Bars3Icon}
            label={t('routine.view.reorderAria')}
          />
        )}
      </li>
    )
  }

  const isUpNext = routine.id === preferredRoutineId

  return (
    <div className={styles.routineDetail}>
      <section className={styles.routineHero}>
        <div>
          {isUpNext && <span className={styles.statusPill}>{t('home.upNext')}</span>}
          <p className={styles.summary}>
            <ClockIcon aria-hidden="true" />{' '}
            {t('home.exerciseCount', { count: routine.exercises.length })} ·{' '}
            {t('home.aboutMinutes', {
              count: Math.max(
                minimumEstimatedMinutes,
                routine.exercises.length * minutesPerExercise,
              ),
            })}
          </p>
        </div>
        <div className={styles.heroActions}>
          <AppButton
            type="link"
            colour="primary"
            width="auto"
            to={`/workouts/routine/${routine.id}`}
          >
            <PlayIcon className="size-5" aria-hidden="true" /> {t('workout.start')}
          </AppButton>
          {!isUpNext && (
            <AppButton
              type="button"
              colour="secondary"
              width="auto"
              onClick={() => void makeUpNext()}
            >
              <StarIcon className="size-5" aria-hidden="true" /> {t('routine.makeUpNext')}
            </AppButton>
          )}
        </div>
      </section>

      <section className={styles.exerciseSection}>
        <div className={styles.sectionHeading}>
          <div>
            <h2>{t('routine.view.orderTitle')}</h2>
            <p>{grouped ? t('routine.view.groupedOrderHelp') : t('routine.view.orderHelp')}</p>
          </div>
          <AppButton
            type="link"
            colour="ghost"
            size="sm"
            width="auto"
            to={`/routines/${routine.id}/edit`}
          >
            <PencilIcon className="size-5" aria-hidden="true" /> {t('routine.view.editExercises')}
          </AppButton>
        </div>

        {grouped ? (
          <div className={styles.groupList}>
            {groups.map((group, groupIndex) => {
              const letter = groupLetter(groupIndex)
              const circuit = group.mode === RoutineGroupMode.CIRCUIT
              // An interval routine is a warm-up, a block repeated and a
              // cool-down, so its parts are named for what they are rather than
              // lettered as blocks whose order says nothing.
              const role = groupRole(group.role)

              return (
                <section key={group.id} className={styles.group}>
                  <header className={styles.groupHeader}>
                    <span className={styles.groupBadge} aria-hidden="true">
                      {role ? t(intervalPartBadge[role], { count: group.rounds }) : letter}
                    </span>
                    <div>
                      {/* A block the athlete named reads by that name; one
                          left unnamed reads by what it is, or by its letter. */}
                      <strong>
                        {group.title ||
                          (role
                            ? t(intervalPartTitle[role])
                            : t('routine.form.blocks.blockName', { letter }))}
                      </strong>
                      {/* A prescribed circuit says so here, beside what it
                          is: how many times round is the first thing anyone
                          reads off a circuit. */}
                      <small>
                        {role
                          ? t(intervalPartNote[role], { count: group.rounds })
                          : circuit
                            ? [
                                t('routine.view.groupCircuit'),
                                group.rounds > 0 &&
                                  t('routine.view.groupRounds', { count: group.rounds }),
                              ]
                                .filter(Boolean)
                                .join(' · ')
                            : t('routine.view.groupStraight')}
                      </small>
                    </div>
                  </header>

                  {circuit &&
                    (group.restBetweenExercisesSeconds > 0 ||
                      group.restBetweenRoundsSeconds > 0) && (
                      <p className={styles.groupRest}>
                        {[
                          group.restBetweenExercisesSeconds > 0 &&
                            t('routine.view.groupRestExercise', {
                              seconds: group.restBetweenExercisesSeconds,
                            }),
                          group.restBetweenRoundsSeconds > 0 &&
                            t('routine.view.groupRestRound', {
                              seconds: group.restBetweenRoundsSeconds,
                            }),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    )}

                  <ol className={styles.exerciseList}>
                    {group.exercises.map((entry, index) =>
                      entry.exercise
                        ? exerciseRow(entry.exercise, index, false, `${group.id}-${index}`, entry)
                        : null,
                    )}
                  </ol>
                </section>
              )
            })}
          </div>
        ) : (
          <ol ref={list} className={styles.exerciseList}>
            {routine.exercises.map((exercise, index) =>
              exerciseRow(
                exercise,
                index,
                true,
                `${exercise.id}-${index}`,
                prescribedAt(routine.exercises, groups[0]?.exercises ?? [], index),
              ),
            )}
          </ol>
        )}
      </section>

      <section className={styles.dangerZone}>
        <div>
          <h2>{t('routine.view.deleteTitle')}</h2>
          <p>{t('routine.view.deleteBody')}</p>
        </div>
        <AppButton
          type="button"
          colour="destructive"
          size="sm"
          width="auto"
          className={styles.deleteRoutine}
          onClick={() => void onDeleteRoutine()}
        >
          <TrashIcon className="size-5" aria-hidden="true" /> {t('common.delete')}
        </AppButton>
        {deleteError && <AppInlineError>{deleteError}</AppInlineError>}
      </section>
    </div>
  )
}
