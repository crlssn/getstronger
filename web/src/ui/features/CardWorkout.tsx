import type { Workout, WorkoutComment, WorkoutGroup } from '@/proto/api/v1/workout_service_pb'
import type { DropdownItem } from '@/types/dropdown'
import type { CSSProperties } from 'react'

import {
  CheckIcon,
  ChevronRightIcon,
  HandThumbUpIcon,
  TrophyIcon,
} from '@heroicons/react/24/outline'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'

import {
  consumeRequestError,
  deleteWorkout,
  likeWorkout,
  postWorkoutComment,
  unlikeWorkout,
} from '@/http/requests'
import { RoutineGroupMode } from '@/proto/api/v1/shared_pb'
import { useToastStore } from '@/stores/toasts'
import { useAuthStore } from '@/stores/auth'
import { useConfirmationStore } from '@/stores/confirmation'
import { AppChip } from '@/ui/components/AppChip'
import { AppStat } from '@/ui/components/AppStat'
import { AppEmptyInline } from '@/ui/components/AppEmptyInline'
import { AppButton } from '@/ui/components/AppButton'
import { AppReactionButton } from '@/ui/components/AppReactionButton'
import { AppTextarea } from '@/ui/components/AppTextarea'
import { AppUnreadDot } from '@/ui/components/AppUnreadDot'
import { PageNavAction } from '@/ui/components/PageNavAction'
import { cn } from '@/ui/cn'
import { CardWorkoutCircuit } from '@/ui/features/CardWorkoutCircuit'
import { CardWorkoutComment } from '@/ui/features/CardWorkoutComment'
import { CardWorkoutExercise } from '@/ui/features/CardWorkoutExercise'
import { RouteThumbnail } from '@/ui/features/RouteThumbnail'
import { intervalPartBadge, intervalPartTitle } from '@/ui/routines/intervalParts'
import { WorkoutRoute } from '@/ui/features/WorkoutRoute'
import { AppInlineError } from '@/ui/components/AppInlineError'
import { DropdownButton } from '@/ui/components/DropdownButton'
import { handle, initials } from '@/utils/names'
import {
  distanceIn,
  formatDistanceIn,
  formatDurationDisplay,
  formatWeightIn,
  weightIn,
} from '@/utils/exerciseMeasurements'
import { formatNumber } from '@/utils/numbers'
import { usePreferencesStore } from '@/stores/preferences'
import { groupLetter, groupRole } from '@/utils/routineGroups'
import { parseRecording } from '@/utils/timedCircuit'
import { workoutSummary } from '@/utils/workoutSummary'
import { useLeave } from '@/utils/useLeave'
import styles from './CardWorkout.module.css'

const maxCommentLength = 500

interface Props {
  workout: Workout
  /** The feed card: one tappable summary rather than the full session. */
  compact: boolean
  /** Logged since the feed was last shown: the row is tinted, and says so in words. */
  unseen?: boolean
  /** A save's record celebration is playing over it: its records light up in turn. */
  celebrating?: boolean
}

/**
 * A finished workout, as a feed summary or as the full session.
 *
 * The two share their headline metrics and their note; what differs is that the
 * compact card is a single link to the workout and carries its author, while
 * the full one is read under the title the nav bar already shows, and adds the
 * exercises and the comments.
 */
export const CardWorkout = ({ workout, compact, unseen = false, celebrating = false }: Props) => {
  const { t } = useTranslation()
  const leave = useLeave()
  const userId = useAuthStore((state) => state.userId)

  const [deleted, setDeleted] = useState(false)
  const [comments, setComments] = useState<WorkoutComment[]>(() => [...workout.comments])
  const [commentInput, setCommentInput] = useState('')
  const [commentError, setCommentError] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [repped, setRepped] = useState(workout.likedByViewer)
  const [repCount, setRepCount] = useState(workout.likeCount)
  const [repError, setRepError] = useState<string>()
  // One exercise open at a time: the list is there so the session reads as its
  // exercises, and two tables at once is what it was built to stop. Keyed
  // rather than indexed, because a grouped session may train one exercise in
  // two blocks and each of them opens on its own.
  const [openExercise, setOpenExercise] = useState('0')
  const [postingComment, setPostingComment] = useState(false)
  const preferredDistanceUnit = usePreferencesStore((state) => state.distanceUnit)
  const preferredWeightUnit = usePreferencesStore((state) => state.weightUnit)

  const {
    setCount,
    personalBestCount,
    durationMinutes,
    finishedDate,
    finishedMoment,
    totalReps,
    totalDistanceKm,
    totalSetSeconds,
  } = workoutSummary(workout)
  const isOwner = workout.user?.id === userId

  // Parsed once rather than per render: a recorded session is a long document,
  // and the comment field below re-renders this card on every keystroke.
  const recording = useMemo(() => parseRecording(workout.recordingJson), [workout.recordingJson])

  // One straight block is the plain session every workout used to be, so it is
  // shown as one rather than wearing a badge saying "Block A".
  const grouped =
    workout.groups.length > 1 ||
    workout.groups.some((group) => group.mode === RoutineGroupMode.CIRCUIT)

  // What the block was: how it ran, and — for a circuit — how many times round
  // it actually went, which is the session's answer rather than the routine's.
  const blockSummary = (group: WorkoutGroup) => {
    if (group.mode !== RoutineGroupMode.CIRCUIT) return t('routine.view.groupStraight')

    const rounds = Math.max(0, ...group.exercises.map((entry) => entry.sets.length))
    return [t('routine.view.groupCircuit'), t('routine.view.groupRounds', { count: rounds })].join(
      ' · ',
    )
  }

  const onDeleteWorkout = async () => {
    const confirmed = await useConfirmationStore.getState().confirm({
      body: t('workout.card.deleteConfirmBody'),
      confirmLabel: t('workout.card.deleteWorkout'),
      destructive: true,
      title: t('workout.card.deleteConfirmTitle', { name: workout.name }),
    })
    if (!confirmed) return

    setActionError(undefined)
    const response = await deleteWorkout(workout.id)
    if (!response) {
      setActionError(consumeRequestError() ?? t('common.somethingWentWrong'))
      return
    }

    useToastStore.getState().success(t('workout.card.deleted'))

    setDeleted(true)
    if (!compact) await leave('/home')
  }

  const dropdownItems: DropdownItem[] = [
    { href: `/workouts/${workout.id}/edit`, title: t('workout.card.editWorkout') },
    { destructive: true, func: onDeleteWorkout, title: t('workout.card.deleteWorkout') },
  ]

  // Moved here first, then on the server: a rep is the lightest thing on the
  // screen and a spinner on it would cost more than the rep is worth. A
  // request that does not land puts the count back where it was.
  const toggleRep = async () => {
    const repping = !repped
    setRepped(repping)
    setRepCount((count) => Math.max(0, count + (repping ? 1 : -1)))
    setRepError(undefined)

    const response = repping ? await likeWorkout(workout.id) : await unlikeWorkout(workout.id)
    if (response) return

    setRepped(!repping)
    setRepCount((count) => Math.max(0, count + (repping ? -1 : 1)))
    setRepError(consumeRequestError() ?? t('common.somethingWentWrong'))
  }

  const postComment = async (event: React.FormEvent) => {
    event.preventDefault()
    const comment = commentInput.trim()
    if (!comment || postingComment) return

    setPostingComment(true)
    setCommentError(undefined)
    try {
      const response = await postWorkoutComment(workout.id, comment)
      if (!response?.comment) {
        setCommentError(consumeRequestError() ?? t('common.somethingWentWrong'))
        return
      }

      setComments((current) => [...current, response.comment as WorkoutComment])
      setCommentInput('')
    } finally {
      setPostingComment(false)
    }
  }

  if (deleted) return null

  // Records light 200ms apart in the order they were trained, and only the
  // first three stagger: a fourth lights with the third.
  let recordsLit = 0
  const recordOrder = (sets: readonly { metadata?: { personalBest: boolean } }[]) =>
    celebrating && sets.some((set) => set.metadata?.personalBest)
      ? Math.min(recordsLit++, 2)
      : undefined

  const personalBestBadge = personalBestCount > 0 && (
    <AppChip tone="record" className={cn(celebrating && styles.recordBadgeLighting)}>
      <TrophyIcon aria-hidden="true" />
      {t('workout.card.prBadge', { count: personalBestCount })}
    </AppChip>
  )

  const metric = (label: string, value: string, unit?: string, tone?: 'record') => (
    <li key={label}>
      <AppStat label={label} value={value} unit={unit} tone={tone} />
    </li>
  )

  // Time is the clock the sets themselves ran for and duration is the clock
  // the session ran on. A workout logged straight through makes them the same
  // number, and two identical numbers under two names read as an error.
  const distinctSetTime =
    totalSetSeconds > 0 && Math.round(totalSetSeconds / 60) !== durationMinutes
  const distance = distanceIn(totalDistanceKm, preferredDistanceUnit)
  const volume = weightIn(workout.intensity, preferredWeightUnit)

  // The units the session actually trained in, then the session's own numbers.
  // Paired rather than listed: a number is read against the one beside it, and
  // an odd count spans the last cell rather than leaving a hole.
  const metricGrid = (
    <ul className={styles.metricGrid}>
      {[
        workout.intensity > 0 && metric(t('workout.totalVolume'), volume.value, volume.unit),
        totalReps > 0 && metric(t('common.reps'), formatNumber(totalReps)),
        totalDistanceKm > 0 && metric(t('common.distance'), distance.value, distance.unit),
        distinctSetTime && metric(t('common.time'), formatDurationDisplay(totalSetSeconds)),
        metric(t('common.duration'), `${durationMinutes}`, t('common.min')),
        metric(t('workout.setsLogged'), `${setCount}`),
        personalBestCount > 0 &&
          metric(t('workout.personalRecords'), `${personalBestCount}`, undefined, 'record'),
      ].filter(Boolean)}
    </ul>
  )

  const note = workout.note && (
    <div className={styles.summaryNote}>
      <p className={styles.eyebrow}>{t('workout.note')}</p>
      <p>{workout.note}</p>
    </div>
  )

  if (compact) {
    // One row of the feed's list card, so the feed reads as one collection
    // rather than a stack of floating cards. The row carried a byline row, a
    // title band and a 2x2 stat grid — around 340px, and a phone showed one
    // and a half.
    return (
      <li className={cn(styles.feedItem, unseen && styles.unseen)}>
        <Link
          to={`/workouts/${workout.id}`}
          className={styles.feedCardLink}
          aria-label={t('workout.card.viewDetails', { name: workout.name })}
        />

        <div className={styles.feedRow}>
          {/* A run is recognised by its shape long before it is read as its
              numbers, so the route takes the tile and the initials fall back
              to the sessions that have no shape to show. Both are decorative:
              the handle beside them is the link to the profile, and two links
              to the same place is one too many for a screen reader. The
              brand's own initials stand in for a name we were not given. */}
          <RouteThumbnail
            recording={recording}
            fallback={
              <span className={styles.avatar} aria-hidden="true">
                {initials(workout.user?.name) || 'GS'}
              </span>
            }
          />

          <div className={styles.feedCopy}>
            {/* The tint says nothing to a screen reader, so the row says it in
                words. */}
            {unseen && <span className="sr-only">{t('home.newWorkout')}</span>}

            {/* Session and account on one line: whose it is belongs with what
                it was, not on a row of its own. */}
            <div className={cn(styles.feedTitle, styles.feedCardControl)}>
              <h2>{workout.name}</h2>
              {/* Gold worn by the row that earned it, not by the whole card:
                  the tinted card said "record" only to sighted readers. */}
              {personalBestCount > 0 && <AppChip tone="record">{t('common.pr')}</AppChip>}
              <Link to={`/users/${workout.user?.id}`}>{handle(workout.user?.username)}</Link>
            </div>

            {/* What the session moved and how far, then what it was made of,
                then the date: the line truncates from the end, and the date is
                the part worth losing first. A unit the session logged nothing
                in is left out — every run read "0 kg", and every lift would now
                read "0 km". Exercises are read with the sets rather than
                instead of them: twenty sets over three exercises and twenty
                over ten are different sessions. */}
            <p className={styles.feedMeta}>
              {[
                workout.intensity > 0 && formatWeightIn(workout.intensity, preferredWeightUnit),
                totalDistanceKm > 0 && formatDistanceIn(totalDistanceKm, preferredDistanceUnit),
                t('home.exerciseCount', { count: workout.exerciseSets.length }),
                t('workout.setsCompact', { count: setCount }),
                finishedDate,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>

          {unseen && <AppUnreadDot />}

          {/* Every card opens the workout, including your own: editing and
              deleting live in the nav bar once it is open. */}
          <ChevronRightIcon className={styles.feedChevron} aria-hidden="true" />
        </div>
      </li>
    )
  }

  // Only the owner sees an empty comments section; for everyone else it is the
  // way to say something, so it is always there.
  const showComments = !isOwner || comments.length > 0

  return (
    <div className={styles.workoutDetail}>
      {isOwner && (
        <PageNavAction>
          <DropdownButton items={dropdownItems} />
          {actionError && <AppInlineError>{actionError}</AppInlineError>}
        </PageNavAction>
      )}

      {/* The nav bar above carries the title, so the author is a byline under
          it rather than a card between the title and the numbers. */}
      {/* The one place the time of day belongs: here it is a fact about the
          session, not a timestamp on a row. */}
      <p className={styles.byline}>
        <Link to={`/users/${workout.user?.id}`}>{handle(workout.user?.username)}</Link>
        <span aria-hidden="true">·</span>
        {finishedMoment}
      </p>

      <section className={styles.summaryCard}>
        <div
          className={cn(styles.completedBand, personalBestCount > 0 && styles.record)}
          // The session's count arrives with its last record.
          style={
            celebrating
              ? ({ '--record-order': Math.min(personalBestCount - 1, 2) } as CSSProperties)
              : undefined
          }
        >
          <p className={styles.completedLabel}>
            <span className={styles.completedMark}>
              <CheckIcon aria-hidden="true" />
            </span>
            {t('workout.completed')}
          </p>
          {personalBestBadge}
        </div>

        {metricGrid}
        {note}
      </section>

      {/* Under the session, above what anyone wrote about it: repping is the
          lighter of the two ways to answer a workout, so it is the one met
          first. */}
      <div className={styles.repRow}>
        <AppReactionButton
          icon={HandThumbUpIcon}
          label={t(repped ? 'workout.card.unrep' : 'workout.card.rep', { count: repCount })}
          count={repCount}
          pressed={repped}
          onClick={() => void toggleRep()}
        />
        {repError && <AppInlineError>{repError}</AppInlineError>}
      </div>

      <section className={styles.detailSection}>
        <header className={styles.sectionHeading}>
          <div>
            <h2>{t('common.exercises')}</h2>
          </div>
          <AppChip>{t('home.exerciseCount', { count: workout.exerciseSets.length })}</AppChip>
        </header>

        {/* A session trained in blocks reads as its blocks; one that was not —
            a plain routine, a quick workout, anything logged before blocks were
            recorded — reads as the flat list it always did. */}
        {grouped ? (
          <div className={styles.blockList}>
            {workout.groups.map((group, groupIndex) => {
              const circuit = group.mode === RoutineGroupMode.CIRCUIT
              const letter = groupLetter(groupIndex)
              // An interval session is a warm-up, a block repeated and a
              // cool-down, so its parts are named for what they are rather than
              // lettered as blocks whose order says nothing.
              const role = groupRole(group.role)

              return (
                <section key={group.id} className={styles.block}>
                  <header className={styles.blockHeader}>
                    <span className={styles.blockBadge} aria-hidden="true">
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
                      <small>{blockSummary(group)}</small>
                    </div>
                  </header>

                  {circuit ? (
                    <CardWorkoutCircuit exercises={group.exercises} />
                  ) : (
                    group.exercises.map((entry, index) => {
                      const key = `${groupIndex}-${index}`

                      return (
                        <CardWorkoutExercise
                          key={key}
                          open={openExercise === key}
                          onToggle={() =>
                            setOpenExercise((current) => (current === key ? '' : key))
                          }
                          exerciseId={entry.exercise?.id}
                          name={entry.exercise?.name}
                          sets={entry.sets}
                          metrics={entry.exercise?.metrics}
                          recordOrder={recordOrder(entry.sets)}
                        />
                      )
                    })
                  )}
                </section>
              )
            })}
          </div>
        ) : (
          <div className={styles.exerciseList}>
            {workout.exerciseSets.map((exerciseSet, index) => {
              const key = String(index)

              return (
                <CardWorkoutExercise
                  key={exerciseSet.exercise?.id}
                  open={openExercise === key}
                  onToggle={() => setOpenExercise((current) => (current === key ? '' : key))}
                  exerciseId={exerciseSet.exercise?.id}
                  name={exerciseSet.exercise?.name}
                  sets={exerciseSet.sets}
                  metrics={exerciseSet.exercise?.metrics}
                  recordOrder={recordOrder(exerciseSet.sets)}
                />
              )
            })}
          </div>
        )}
      </section>

      {/* The route is what the session was, so it reads with the exercises
          rather than below what other people said about them. */}
      {recording && <WorkoutRoute recording={recording} />}

      {showComments && (
        <section className={styles.commentsCard}>
          <header className={styles.sectionHeading}>
            <div>
              <h2>{t('workout.card.comments')}</h2>
            </div>
            <AppChip>{comments.length}</AppChip>
          </header>

          {comments.length > 0 ? (
            <div className={styles.commentList}>
              {comments.map((comment) => (
                <CardWorkoutComment
                  key={comment.id}
                  user={comment.user}
                  timestamp={comment.createdAt}
                  comment={comment.comment}
                />
              ))}
            </div>
          ) : (
            <AppEmptyInline>{t('workout.card.noComments')}</AppEmptyInline>
          )}

          <form className={styles.commentForm} onSubmit={(event) => void postComment(event)}>
            <label htmlFor="workout-comment">{t('workout.card.addComment')}</label>
            <AppTextarea
              autosize
              id="workout-comment"
              maxLength={maxCommentLength}
              placeholder={t('workout.card.commentPlaceholder')}
              required
              rows={2}
              value={commentInput}
              onChange={(event) => setCommentInput(event.target.value)}
            />
            <div>
              <small>
                {commentInput.trim().length}/{maxCommentLength}
              </small>
              <AppButton
                type="submit"
                colour="primary"
                size="sm"
                width="auto"
                disabled={!commentInput.trim() || postingComment}
              >
                {postingComment ? t('workout.card.posting') : t('workout.card.postComment')}
              </AppButton>
            </div>
          </form>
          {commentError && <AppInlineError>{commentError}</AppInlineError>}
        </section>
      )}
    </div>
  )
}
