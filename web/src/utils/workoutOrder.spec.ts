import type { MessageInitShape } from '@bufbuild/protobuf'

import { create } from '@bufbuild/protobuf'
import { describe, expect, test } from 'vitest'

import { WorkoutSchema } from '@/proto/api/v1/workout_service_pb'
import { moveWithinBlock, reorderableBlocks } from './workoutOrder'

type WorkoutInit = MessageInitShape<typeof WorkoutSchema>

const trained = (exercises: string[], blocks: string[][] = []) =>
  create(WorkoutSchema, {
    exerciseSets: exercises.map((id) => ({ exercise: { id } })),
    groups: blocks.map((block, index) => ({
      id: `block-${index}`,
      exercises: block.map((id) => ({ exercise: { id } })),
    })),
  } satisfies WorkoutInit)

const move = (workout: ReturnType<typeof trained>, from: number, to: number) =>
  moveWithinBlock(workout, from, to).map((exerciseSet) => exerciseSet.exercise?.id)

describe('reorderableBlocks', () => {
  test('lets every exercise of a workout without blocks trade places', () => {
    expect([...reorderableBlocks(trained(['a', 'b'])).keys()]).toEqual(['a', 'b'])
  })

  test('names the block of each exercise that shares one', () => {
    const blocks = reorderableBlocks(trained(['a', 'b', 'c'], [['a'], ['b', 'c']]))

    expect([...blocks]).toEqual([
      ['b', 'block-1'],
      ['c', 'block-1'],
    ])
  })

  test('leaves out an exercise trained in several blocks', () => {
    const blocks = reorderableBlocks(trained(['walk', 'run'], [['walk'], ['run', 'walk']]))

    expect(blocks.size).toBe(0)
  })

  test('has nothing to reorder in a workout of one exercise', () => {
    expect(reorderableBlocks(trained(['a'])).size).toBe(0)
  })
})

describe('moveWithinBlock', () => {
  test('moves an exercise anywhere in a workout without blocks', () => {
    expect(move(trained(['a', 'b', 'c']), 0, 2)).toEqual(['b', 'c', 'a'])
    expect(move(trained(['a', 'b', 'c']), 2, 0)).toEqual(['c', 'a', 'b'])
  })

  test('stops at the edge of the block', () => {
    const workout = trained(
      ['a', 'b', 'c', 'd'],
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    )

    expect(move(workout, 0, 3)).toEqual(['b', 'a', 'c', 'd'])
    expect(move(workout, 1, 2)).toEqual(['a', 'b', 'c', 'd'])
    expect(move(workout, 2, 1)).toEqual(['a', 'b', 'c', 'd'])
  })

  // One arrow press asks for the next place, which the fixed exercise holds.
  test('steps over an exercise that keeps its place', () => {
    const workout = trained(['a', 'shared', 'b'], [['a', 'shared', 'b'], ['shared']])

    expect(move(workout, 0, 1)).toEqual(['b', 'shared', 'a'])
    expect(move(workout, 2, 1)).toEqual(['b', 'shared', 'a'])
    expect(move(workout, 1, 0)).toEqual(['a', 'shared', 'b'])
  })
})
