import type { Workout } from '@/proto/api/v1/workout_service_pb'

/**
 * The block each exercise can be reordered within, keyed by exercise.
 *
 * The edit form is one flat list, so an exercise trained in several blocks is
 * absent: its single row cannot say where it goes in each. So is one with
 * nothing in its block to trade places with. The store applies the same rule.
 */
export const reorderableBlocks = (workout: Workout): Map<string, string> => {
  const listed = workout.exerciseSets.map((exerciseSet) => exerciseSet.exercise?.id ?? '')
  const occurrences = workout.groups.flatMap((group) =>
    group.exercises.map((entry) => ({ id: entry.exercise?.id ?? '', block: group.id })),
  )

  // A workout logged without blocks reorders freely, as one block would.
  const placed = workout.groups.length ? occurrences : listed.map((id) => ({ id, block: '' }))
  const once = placed.filter(({ id }) => placed.filter((other) => other.id === id).length === 1)

  return new Map(
    once
      .filter(({ block }) => once.filter((other) => other.block === block).length > 1)
      .map(({ id, block }) => [id, block]),
  )
}

/**
 * The exercises after the one at `from` is dropped at `to`, held to its block.
 *
 * Only the places the block's reorderable exercises hold change hands. A drop
 * short of the next of them, on a row that keeps its place, steps over it.
 */
export const moveWithinBlock = (
  workout: Workout,
  from: number,
  to: number,
): Workout['exerciseSets'] => {
  const { exerciseSets } = workout
  const blocks = reorderableBlocks(workout)
  const blockAt = (index: number) => blocks.get(exerciseSets[index]?.exercise?.id ?? '')

  const block = blockAt(from)
  if (block === undefined) return exerciseSets

  const places = exerciseSets.map((_, index) => index).filter((index) => blockAt(index) === block)
  const start = places.indexOf(from)
  const passed = places.filter((place) =>
    to > from ? place > from && place <= to : place < from && place >= to,
  ).length
  const end = start + Math.sign(to - from) * Math.max(passed, 1)
  if (end < 0 || end >= places.length) return exerciseSets

  const order = [...places]
  order.splice(end, 0, ...order.splice(start, 1))

  const moved = [...exerciseSets]
  places.forEach((place, index) => {
    const source = exerciseSets[order[index] ?? place]
    if (source) moved[place] = source
  })
  return moved
}
