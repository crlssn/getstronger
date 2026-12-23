import { describe, expect, it } from 'vitest'
import { DistanceUnit, ExerciseMetric, WeightUnit } from '@/proto/api/v1/shared_pb'
import {
  bestExerciseSet,
  formatDistanceIn,
  formatDurationDisplay,
  formatExerciseSet,
  formatMeasurementDuration,
  formatSetPace,
  isDistanceTimeExercise,
  paceIn,
  speedIn,
  spokenDuration,
  weightIn,
} from '@/utils/exerciseMeasurements'

const distanceTime = { metrics: [ExerciseMetric.DISTANCE, ExerciseMetric.TIME] }

describe('formatMeasurementDuration', () => {
  it('keeps the round-trippable m:ss input format', () => {
    expect(formatMeasurementDuration(1812)).toBe('30:12')
    expect(formatMeasurementDuration(45)).toBe('0:45')
  })
})

describe('formatDurationDisplay', () => {
  it('splits into minutes and seconds', () => {
    expect(formatDurationDisplay(1812)).toBe('30 min 12 sec')
  })

  it('drops the zero part', () => {
    expect(formatDurationDisplay(1800)).toBe('30 min')
    expect(formatDurationDisplay(45)).toBe('45 sec')
  })
})

describe('weightIn', () => {
  it("keeps the figure apart from its unit and follows the athlete's unit", () => {
    expect(weightIn(100)).toEqual({ value: '100', unit: 'kg' })
    expect(weightIn(100, WeightUnit.KILOGRAMS)).toEqual({ value: '100', unit: 'kg' })
    expect(weightIn(106.59, WeightUnit.POUNDS)).toEqual({ value: '235', unit: 'lbs' })
  })
})

describe('formatDistanceIn', () => {
  it('shows kilometres the way a kilometre reader wants them', () => {
    expect(formatDistanceIn(0.744, DistanceUnit.KILOMETERS)).toBe('744 m')
    expect(formatDistanceIn(5.25, DistanceUnit.KILOMETERS)).toBe('5.25 km')
  })

  // Metres are a sub-unit of ground covered, not of nothing: a week with no
  // distance in it reads "0 km", where "0 m" reads as a measured distance.
  it('leaves nothing covered in the whole unit', () => {
    expect(formatDistanceIn(0, DistanceUnit.KILOMETERS)).toBe('0 km')
    expect(formatDistanceIn(0, DistanceUnit.MILES)).toBe('0 mi')
  })

  it('converts to the unit the athlete reads in', () => {
    expect(formatDistanceIn(1.61, DistanceUnit.MILES)).toBe('1 mi')
    expect(formatDistanceIn(0.744, DistanceUnit.MILES)).toBe('0.46 mi')
  })

  it('falls back to kilometres when no unit was chosen', () => {
    expect(formatDistanceIn(5.25)).toBe('5.25 km')
  })
})

describe('spokenDuration', () => {
  // The recorder hands these to a speech synthesiser, so they are read out
  // rather than glanced at: "two minutes", never "one hundred and twenty".
  it('says a whole duration in minutes and a partial one in both', () => {
    expect(spokenDuration(120)).toBe('2 minutes')
    expect(spokenDuration(60)).toBe('1 minute')
    expect(spokenDuration(90)).toBe('1 minute 30 seconds')
    expect(spokenDuration(45)).toBe('45 seconds')
    expect(spokenDuration(1)).toBe('1 second')
  })
})

describe('paceIn', () => {
  it("keeps the figure apart from its unit and follows the athlete's unit", () => {
    expect(paceIn(300)).toEqual({ value: '5:00', unit: '/km' })
    expect(paceIn(324.3)).toEqual({ value: '5:24', unit: '/km' })
    expect(paceIn(300, DistanceUnit.MILES)).toEqual({ value: '8:03', unit: '/mi' })
  })
})

describe('speedIn', () => {
  it("reads the same movement as pace does, in the athlete's unit", () => {
    expect(speedIn(300)).toEqual({ value: '12', unit: 'km/h' })
    expect(speedIn(324.3)).toEqual({ value: '11.1', unit: 'km/h' })
    // Miles per hour rather than "mi/h": nobody reads a speed that way.
    expect(speedIn(300, DistanceUnit.MILES)).toEqual({ value: '7.5', unit: 'mph' })
  })

  it('has no speed for a pace that covered nothing', () => {
    expect(speedIn(0)).toBeUndefined()
  })
})

describe('isDistanceTimeExercise', () => {
  it('matches only the exact distance × time pair', () => {
    expect(isDistanceTimeExercise(distanceTime)).toBe(true)
    expect(isDistanceTimeExercise({ metrics: [ExerciseMetric.DISTANCE] })).toBe(false)
    expect(
      isDistanceTimeExercise({
        metrics: [ExerciseMetric.DISTANCE, ExerciseMetric.TIME, ExerciseMetric.REPS],
      }),
    ).toBe(false)
    expect(isDistanceTimeExercise({ metrics: [] })).toBe(false)
  })
})

describe('formatSetPace', () => {
  it('formats minutes per distance unit', () => {
    expect(
      formatSetPace({ distance: 5, durationSeconds: 1812, distanceUnit: DistanceUnit.KILOMETERS }),
    ).toBe('6:02 min/km')
    expect(
      formatSetPace({ distance: 3, durationSeconds: 1500, distanceUnit: DistanceUnit.MILES }),
    ).toBe('8:20 min/mi')
  })

  it('returns undefined without both a distance and a time', () => {
    expect(formatSetPace({ distance: 0, durationSeconds: 1812 })).toBeUndefined()
    expect(formatSetPace({ distance: 5, durationSeconds: 0 })).toBeUndefined()
    expect(formatSetPace({})).toBeUndefined()
  })
})

describe('formatExerciseSet', () => {
  it('appends pace for distance × time exercises', () => {
    expect(
      formatExerciseSet(
        { distance: 5, durationSeconds: 1812, distanceUnit: DistanceUnit.KILOMETERS },
        distanceTime,
      ),
    ).toBe('5 km · 30 min 12 sec (6:02 min/km)')
  })

  it('joins weight and reps with the multiplication sign', () => {
    expect(formatExerciseSet({ weight: 92.5, reps: 3 }, { metrics: [] })).toBe('92.5 kg × 3')
    expect(
      formatExerciseSet(
        { weight: 60, reps: 8, distance: 1, distanceUnit: DistanceUnit.KILOMETERS },
        { metrics: [ExerciseMetric.WEIGHT, ExerciseMetric.REPS, ExerciseMetric.DISTANCE] },
      ),
    ).toBe('60 kg × 8 · 1 km')
  })

  it('shows a sub-kilometre set in metres', () => {
    expect(
      formatExerciseSet(
        { distance: 0.68, durationSeconds: 240, distanceUnit: DistanceUnit.KILOMETERS },
        distanceTime,
      ),
    ).toBe('680 m · 4 min (5:53 min/km)')
  })

  it('leaves miles alone below one', () => {
    expect(
      formatExerciseSet(
        { distance: 0.5, durationSeconds: 240, distanceUnit: DistanceUnit.MILES },
        distanceTime,
      ),
    ).toBe('0.5 mi · 4 min (8:00 min/mi)')
  })

  it('leaves other metric combinations without a pace', () => {
    expect(
      formatExerciseSet(
        { distance: 1, durationSeconds: 90, reps: 4, distanceUnit: DistanceUnit.KILOMETERS },
        { metrics: [ExerciseMetric.REPS, ExerciseMetric.DISTANCE, ExerciseMetric.TIME] },
      ),
    ).toBe('4 · 1 km · 1 min 30 sec')
  })
})

// The same order the server ranks personal bests in (067_personal_best_pace), so
// the best set a row names is never a different set from the one holding the
// record.
describe('bestExerciseSet', () => {
  const lift = { metrics: [ExerciseMetric.WEIGHT, ExerciseMetric.REPS] }

  it('takes the heaviest set, then the most reps at that weight', () => {
    const sets = [
      { id: 'a', weight: 100, reps: 8 },
      { id: 'b', weight: 110, reps: 2 },
      { id: 'c', weight: 110, reps: 3 },
    ]
    expect(bestExerciseSet(sets, lift)?.id).toBe('c')
  })

  it('gives a tie to the earliest set', () => {
    const sets = [
      { id: 'a', weight: 100, reps: 5 },
      { id: 'b', weight: 100, reps: 5 },
    ]
    expect(bestExerciseSet(sets, lift)?.id).toBe('a')
  })

  it('ranks only by what the exercise measures', () => {
    const sets = [
      { id: 'a', distance: 5, durationSeconds: 1500, weight: 0 },
      { id: 'b', distance: 4, durationSeconds: 1800, weight: 20 },
    ]
    expect(bestExerciseSet(sets, distanceTime)?.id).toBe('a')
  })

  // Paired with distance, time reads the other way round: the record is the
  // fastest run at the furthest distance, which is the pace every screen
  // showing one of these sets already displays.
  it('takes the furthest run, then the quickest at that distance', () => {
    const sets = [
      { id: 'a', distance: 0.1, durationSeconds: 20 },
      { id: 'b', distance: 0.2, durationSeconds: 50 },
      { id: 'c', distance: 0.1, durationSeconds: 12 },
    ]
    expect(bestExerciseSet(sets, distanceTime)?.id).toBe('b')
    expect(bestExerciseSet(sets.slice(0, 1).concat(sets[2]), distanceTime)?.id).toBe('c')
  })

  it('is no record for a distance logged with no time on it', () => {
    const sets = [
      { id: 'a', distance: 0.1, durationSeconds: 0 },
      { id: 'b', distance: 0.1, durationSeconds: 12 },
    ]
    expect(bestExerciseSet(sets, distanceTime)?.id).toBe('b')
  })

  it('still takes the longest hold when time is measured alone', () => {
    const hold = { metrics: [ExerciseMetric.TIME] }
    const sets = [
      { id: 'a', durationSeconds: 30 },
      { id: 'b', durationSeconds: 60 },
    ]
    expect(bestExerciseSet(sets, hold)?.id).toBe('b')
  })

  it('has no best set among none', () => {
    expect(bestExerciseSet([], lift)).toBeUndefined()
  })
})
