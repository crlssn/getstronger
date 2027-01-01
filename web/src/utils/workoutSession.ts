import type { RoutineGroup } from '@/proto/api/v1/routine_service_pb'
import type { Exercise } from '@/proto/api/v1/shared_pb'
import type { Set } from '@/types/workout'
import type { GroupMode, GroupRole } from '@/utils/routineGroups'

import { RoutineGroupMode } from '@/proto/api/v1/shared_pb'
import { hasAnyExerciseSetValue, isExerciseSetComplete } from '@/utils/exerciseMeasurements'
import { defaultRestSeconds, groupRole } from '@/utils/routineGroups'

/** How much a "+30 sec" tap adds to a running rest. */
export const restExtensionSeconds = 30

/**
 * The session clock, as the header shows it.
 *
 * Under an hour it is m:ss so the shape stays familiar; past one it gains the
 * hours rather than counting to 90 minutes.
 */
export const elapsedLabel = (seconds: number): string => {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainder = (seconds % 60).toString().padStart(2, '0')

  if (hours > 0) return `${hours}:${minutes.toString().padStart(2, '0')}:${remainder}`
  return `${minutes}:${remainder}`
}

export interface SessionExercise {
  exercise: Exercise
  sets: Set[]
}

/** Sets with everything their exercise measures filled in. */
export const loggedSetCount = (entries: readonly SessionExercise[]): number =>
  entries.reduce(
    (total, { exercise, sets }) =>
      total + sets.filter((set) => isExerciseSetComplete(set, exercise)).length,
    0,
  )

/** Holds a value somebody entered, but not everything its exercise measures. */
export const isPartialSet = (set: Set, exercise: Exercise): boolean =>
  hasAnyExerciseSetValue(set, exercise) && !isExerciseSetComplete(set, exercise)

/** Sets somebody started and did not finish, which is what blocks a save. */
export const incompleteSetCount = (entries: readonly SessionExercise[]): number =>
  entries.reduce(
    (total, { exercise, sets }) => total + sets.filter((set) => isPartialSet(set, exercise)).length,
    0,
  )

export type FinishBlocker =
  | { reason: 'loading' }
  | { reason: 'noExercises' }
  | { reason: 'partialSets'; count: number }
  | { reason: 'nothingLogged' }

/**
 * Why the session cannot be saved yet, or `undefined` when it can.
 *
 * An empty quick workout is not blocked by "no exercises": there is nothing to
 * fix, only something to add, and the screen says that in its own empty state.
 */
export const finishBlocker = (
  entries: readonly SessionExercise[] | undefined,
  quickWorkout: boolean,
): FinishBlocker | undefined => {
  if (!entries) return { reason: 'loading' }
  if (!entries.length) return quickWorkout ? undefined : { reason: 'noExercises' }

  const partial = incompleteSetCount(entries)
  if (partial > 0) return { reason: 'partialSets', count: partial }

  if (!loggedSetCount(entries)) return { reason: 'nothingLogged' }
  return undefined
}

/**
 * The set the user is about to log, which is the row that carries the emphasis.
 *
 * Returns -1 when every set is done, so nothing is highlighted on an exercise
 * that has been worked through.
 */
export const activeSetIndex = (sets: readonly Set[], exercise?: Exercise): number =>
  sets.findIndex((set) => !isExerciseSetComplete(set, exercise))

/**
 * The station to move to after completing the one at `from`.
 *
 * The next unfinished one below it, or failing that the first unfinished one
 * anywhere — so working out of order still lands somewhere useful. Returns -1
 * once everything is done.
 */
export const nextUnfinishedStation = (
  stations: readonly { key: string }[],
  completed: Record<string, boolean>,
  from: number,
): number => {
  const below = stations.findIndex((station, index) => index > from && !completed[station.key])
  if (below >= 0) return below

  return stations.findIndex((station, index) => index !== from && !completed[station.key])
}

/**
 * One exercise where the session trains it.
 *
 * The key is the exercise's ID the first time it appears and gains a suffix
 * after that, so a routine that trains the bench press in two groups logs two
 * sets of sets — and every routine written before repeats were allowed keeps
 * the keys, and therefore the drafts, it already had.
 */
export interface SessionStation {
  key: string
  exercise: Exercise
  /** How long this station rests between sets. */
  restSeconds: number
}

/** One block of the session: stations, and how they are worked through. */
export interface SessionGroup {
  id: string
  mode: GroupMode
  restBetweenExercisesSeconds: number
  restBetweenRoundsSeconds: number
  /**
   * How many times the routine prescribes going round; zero is the open-ended
   * circuit that runs for as many rounds as the session takes.
   */
  rounds: number
  /** Where this block sits in an interval routine, or nothing where it is not one. */
  role: GroupRole
  /** Whether the repeating block drops its last exercise on its final round. */
  skipLastOnFinalRound: boolean
  /** What the athlete named this block, or nothing where they left it unnamed. */
  title: string
  stations: SessionStation[]
}

const stationKey = (exerciseID: string, occurrence: number): string =>
  occurrence === 0 ? exerciseID : `${exerciseID}#${occurrence + 1}`

/**
 * The session laid out in blocks.
 *
 * Built from the routine's groups, narrowed to the exercises the session
 * actually holds. Anything the routine does not know about — a quick workout,
 * or an exercise added mid-session — trails behind as a straight block, which
 * is how it is trained.
 */
export const sessionGroups = (
  groups: readonly RoutineGroup[] | undefined,
  exercises: readonly Exercise[],
): SessionGroup[] => {
  const byId = new Map(exercises.map((exercise) => [exercise.id, exercise]))
  const occurrences = new Map<string, number>()

  const stationFor = (exercise: Exercise, restSeconds = defaultRestSeconds): SessionStation => {
    const occurrence = occurrences.get(exercise.id) ?? 0
    occurrences.set(exercise.id, occurrence + 1)
    return { key: stationKey(exercise.id, occurrence), exercise, restSeconds }
  }

  const blocks: SessionGroup[] = []
  for (const group of groups ?? []) {
    const circuit = group.mode === RoutineGroupMode.CIRCUIT
    const stations = group.exercises.flatMap((entry) => {
      const exercise = byId.get(entry.exercise?.id ?? '')
      if (!exercise) return []

      // A circuit rests between exercises and between rounds, so a set rest
      // stored against one of its exercises is not the session's to take.
      return [circuit ? stationFor(exercise) : stationFor(exercise, entry.restSeconds)]
    })

    blocks.push({
      id: group.id,
      mode: circuit ? 'circuit' : 'straight',
      restBetweenExercisesSeconds: group.restBetweenExercisesSeconds,
      restBetweenRoundsSeconds: group.restBetweenRoundsSeconds,
      // Only a circuit goes round, so only a circuit is prescribed rounds.
      rounds: circuit ? group.rounds : 0,
      role: groupRole(group.role),
      skipLastOnFinalRound: group.skipLastOnFinalRound,
      title: group.title,
      stations,
    })
  }

  // Whatever the groups did not account for: every exercise of a quick workout,
  // and anything added while training.
  const held = new Map<string, number>()
  exercises.forEach((exercise) => held.set(exercise.id, (held.get(exercise.id) ?? 0) + 1))

  const trailing: SessionStation[] = []
  for (const [exerciseID, count] of held) {
    const exercise = byId.get(exerciseID)
    if (!exercise) continue

    for (let index = occurrences.get(exerciseID) ?? 0; index < count; index += 1) {
      trailing.push(stationFor(exercise))
    }
  }

  if (blocks.length === 0 || trailing.length > 0) {
    blocks.push({
      id: 'ungrouped',
      mode: 'straight',
      restBetweenExercisesSeconds: 0,
      restBetweenRoundsSeconds: 0,
      rounds: 0,
      role: '',
      skipLastOnFinalRound: false,
      title: '',
      stations: trailing,
    })
  }

  return blocks.filter((block) => block.stations.length > 0)
}

/**
 * One block as a save describes it: how it ran, and how many sets each of its
 * exercises logged there.
 *
 * The sets themselves travel with the workout — one copy of them is enough —
 * and a block states how many of each exercise's it took. The blocks are read
 * in order against that list, which is what lets an exercise trained in two of
 * them split between the two.
 */
export interface SavedGroup {
  mode: GroupMode
  restBetweenExercisesSeconds: number
  restBetweenRoundsSeconds: number
  rounds: number
  role: GroupRole
  skipLastOnFinalRound: boolean
  title: string
  exercises: { exerciseId: string; setCount: number }[]
}

/**
 * The session's blocks as the save describes them.
 *
 * A station that logged nothing is left out, and a block left holding nothing
 * with it: a block with no work in it is not part of the session that happened.
 */
export const savedGroups = (
  blocks: readonly SessionGroup[],
  setCounts: Record<string, number>,
): SavedGroup[] =>
  blocks
    .map((block) => ({
      mode: block.mode,
      restBetweenExercisesSeconds: block.restBetweenExercisesSeconds,
      restBetweenRoundsSeconds: block.restBetweenRoundsSeconds,
      rounds: block.rounds,
      role: block.role,
      skipLastOnFinalRound: block.skipLastOnFinalRound,
      title: block.title,
      exercises: block.stations
        .map((station) => ({
          exerciseId: station.exercise.id,
          setCount: setCounts[station.key] ?? 0,
        }))
        .filter((entry) => entry.setCount > 0),
    }))
    .filter((block) => block.exercises.length > 0)

/**
 * The station the session moves to once a block is finished with.
 *
 * The first unfinished one outside it: completing a circuit ticks off every
 * exercise in the block at once, so the block's own stations are not where the
 * session goes next even while nothing has ticked them off yet.
 */
export const nextStationOutsideGroup = (
  stations: readonly SessionStation[],
  group: SessionGroup,
  completed: Record<string, boolean>,
): SessionStation | undefined => {
  const inside = new Set(group.stations.map((station) => station.key))
  return stations.find((station) => !inside.has(station.key) && !completed[station.key])
}

/**
 * The round a circuit is on, read off what has been logged.
 *
 * The round only turns over once every exercise in it has taken its set, so an
 * athlete part-way round is still in the round they are walking through. It can
 * run past the rounds the routine prescribed: the prescription is a target, and
 * a reopened block keeps counting.
 */
export const circuitRound = (group: SessionGroup, loggedCounts: Record<string, number>): number =>
  completedCircuitRounds(group, loggedCounts) + 1

/** Rounds every station in the group has already taken a set in. */
export const completedCircuitRounds = (
  group: SessionGroup,
  loggedCounts: Record<string, number>,
): number => {
  if (!group.stations.length) return 0

  return Math.min(...group.stations.map((station) => loggedCounts[station.key] ?? 0))
}

/**
 * How many rounds a circuit lays out, read off the rows its stations hold.
 *
 * A round is one row of every station, so the block is as long as its longest
 * station — never shorter than the prescription, and never shorter than one.
 */
export const circuitRoundCount = (group: SessionGroup, setCounts: Record<string, number>): number =>
  Math.max(group.rounds, 1, ...group.stations.map((station) => setCounts[station.key] ?? 0))

/** Where completing a round of a circuit leaves the session. */
export type CircuitStep =
  { kind: 'nextRound'; round: number; restSeconds: number } | { kind: 'groupComplete' }

/**
 * The step a circuit takes after the round in front of you.
 *
 * Into the round after it, resting for the one that closed — or, from a round
 * reopened to correct it, back to the round the block had already reached.
 *
 * A circuit prescribed for a number of rounds walks out of its last one, and
 * that is where `groupComplete` comes from. One prescribed for none has no last
 * round: it ends when the session says so.
 *
 * `completedRounds` is how many rounds every station in the group has logged.
 */
export const nextCircuitRound = (
  group: SessionGroup,
  round: number,
  completedRounds: number,
): CircuitStep => {
  const next = Math.max(round + 1, completedRounds + 1)

  if (group.rounds > 0 && next > group.rounds) return { kind: 'groupComplete' }

  return { kind: 'nextRound', round: next, restSeconds: group.restBetweenRoundsSeconds }
}
