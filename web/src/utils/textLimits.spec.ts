import type { DescMessage } from '@bufbuild/protobuf'

import { getOption } from '@bufbuild/protobuf'
import { describe, expect, test } from 'vitest'

import { SignupRequestSchema } from '@/proto/api/v1/auth_service_pb'
import { CreateExerciseRequestSchema } from '@/proto/api/v1/exercise_service_pb'
import {
  CreatePlanRequestSchema,
  CreateRoutineRequestSchema,
} from '@/proto/api/v1/routine_service_pb'
import { UpdateUserNameRequestSchema } from '@/proto/api/v1/user_service_pb'
import { CreateWorkoutRequestSchema, WorkoutSchema } from '@/proto/api/v1/workout_service_pb'
import { field as fieldRules } from '@/proto/buf/validate/validate_pb'

import { isNoteTooLong, maxNameLength, maxNoteLength } from './textLimits'

const maxLen = (schema: DescMessage, name: string) => {
  const rules = getOption(
    schema.fields.find((field) => field.name === name)!,
    fieldRules,
  )
  return rules.type.case === 'string' ? Number(rules.type.value.maxLen) : undefined
}

// A field that stops later than the API lets an athlete type what cannot be
// saved, and an offline save of it is dropped on replay.
describe('the limits match the API', () => {
  test.each([
    ['signup', SignupRequestSchema],
    ['account', UpdateUserNameRequestSchema],
    ['exercise', CreateExerciseRequestSchema],
    ['routine', CreateRoutineRequestSchema],
    ['plan', CreatePlanRequestSchema],
  ])('%s name', (_, schema) => {
    expect(maxLen(schema, 'name')).toBe(maxNameLength)
  })

  test.each([
    ['new', CreateWorkoutRequestSchema],
    ['edited', WorkoutSchema],
  ])('%s workout note', (_, schema) => {
    expect(maxLen(schema, 'note')).toBe(maxNoteLength)
  })
})

describe('isNoteTooLong', () => {
  test('takes a note at the limit and refuses one past it', () => {
    expect(isNoteTooLong('x'.repeat(maxNoteLength))).toBe(false)
    expect(isNoteTooLong('x'.repeat(maxNoteLength + 1))).toBe(true)
  })

  test('counts an emoji once, as the API does', () => {
    expect(isNoteTooLong('💪'.repeat(maxNoteLength))).toBe(false)
  })
})
