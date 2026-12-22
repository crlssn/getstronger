import { describe, expect, test } from 'vitest'

import { parseDuration } from './parseDuration'

describe('parseDuration', () => {
  test('reads minutes and seconds from a colon form', () => {
    expect(parseDuration('1:30')).toBe(90)
    expect(parseDuration('0:45')).toBe(45)
    expect(parseDuration('12:00')).toBe(720)
  })

  test('fills in a missing half of the colon form', () => {
    expect(parseDuration('2:')).toBe(120)
    expect(parseDuration(':30')).toBe(30)
  })

  // A stopwatch reads "1:30" for what you type as "130"; treating bare digits
  // as raw seconds would make that 2:10.
  test('fills bare digits in from the right, like a stopwatch', () => {
    expect(parseDuration('45')).toBe(45)
    expect(parseDuration('130')).toBe(90)
    expect(parseDuration('1230')).toBe(750)
    expect(parseDuration('5')).toBe(5)
  })

  test('is nothing at all for an empty field', () => {
    expect(parseDuration('')).toBeUndefined()
    expect(parseDuration('   ')).toBeUndefined()
  })

  // A half-typed value must not wipe the number that was already there.
  test('keeps the previous value for something unreadable', () => {
    expect(parseDuration('abc', 90)).toBe(90)
    expect(parseDuration('-1:30', 90)).toBe(90)
    expect(parseDuration('1:-30', 90)).toBe(90)
    expect(parseDuration('1:2:3:4', 90)).toBe(90)
  })

  test('has nothing to keep when there was no previous value', () => {
    expect(parseDuration('abc')).toBeUndefined()
  })

  test('reads hours, minutes and seconds from a three-part colon form', () => {
    expect(parseDuration('1:05:00')).toBe(3900)
    expect(parseDuration('2:00:30')).toBe(7230)
    expect(parseDuration('65:00')).toBe(3900)
  })

  // The stopwatch reads 1:05:00 for what you type as "10500".
  test('reads the digits before the last four as hours', () => {
    expect(parseDuration('10500')).toBe(3900)
    expect(parseDuration('123456')).toBe(12 * 3600 + 34 * 60 + 56)
  })

  // Both forms must agree on what "90 seconds" means.
  test('carries 60 or more seconds into the minutes in both forms', () => {
    expect(parseDuration('1:90')).toBe(150)
    expect(parseDuration('190')).toBe(150)
    expect(parseDuration('1:90:00')).toBe(9000)
    expect(parseDuration('19000')).toBe(9000)
  })

  test('ignores stray characters around the digits', () => {
    expect(parseDuration(' 1m30 ')).toBe(90)
  })
})
