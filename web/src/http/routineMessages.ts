import type { RoutineExercise, RoutineGroup } from '@/proto/api/v1/routine_service_pb'
import type { Exercise } from '@/proto/api/v1/shared_pb'
import type { DraftGroup, ExerciseTracking } from '@/utils/routineGroups'

import { RoutineExerciseTracking } from '@/proto/api/v1/routine_service_pb'
import { RoutineGroupMode } from '@/proto/api/v1/shared_pb'
import { roleMessages } from '@/utils/routineGroups'

// How the block counts an occurrence's work, and so which of the three
// prescriptions below it the server reads.
const trackingMessages: Record<ExerciseTracking, RoutineExerciseTracking> = {
  sets: RoutineExerciseTracking.SETS,
  timed: RoutineExerciseTracking.TIMED,
  distance: RoutineExerciseTracking.DISTANCE,
}

/**
 * The builder's blocks as the API describes them.
 *
 * The groups say how the exercises are worked through. A routine that is one
 * plain block sends none, which is what every routine sent before grouping.
 */
export const routineGroupMessages = (groups: readonly DraftGroup[] | undefined): RoutineGroup[] =>
  (groups ?? []).map(
    (group) =>
      ({
        mode: group.mode === 'circuit' ? RoutineGroupMode.CIRCUIT : RoutineGroupMode.STRAIGHT,
        restBetweenExercisesSeconds: group.restBetweenExercisesSeconds,
        restBetweenRoundsSeconds: group.restBetweenRoundsSeconds,
        rounds: group.rounds,
        role: roleMessages[group.role],
        skipLastOnFinalRound: group.skipLastOnFinalRound,
        title: group.title,
        exercises: group.entries.map(
          (entry) =>
            ({
              exercise: { id: entry.exerciseId } as Exercise,
              restSeconds: entry.restSeconds,
              targetDurationSeconds: entry.targetDurationSeconds,
              tracking: trackingMessages[entry.tracking],
              sets: entry.sets,
              targetDistanceMeters: entry.targetDistanceMeters,
            }) as RoutineExercise,
        ),
      }) as RoutineGroup,
  )
