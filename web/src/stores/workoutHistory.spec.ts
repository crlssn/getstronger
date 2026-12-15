import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/http/requests', () => ({ getDashboard: vi.fn() }))

import { getDashboard } from '@/http/requests'
import { cacheWorkoutHistory, workoutHistoryCached } from './workoutHistory.testing'
import { workoutHistoryChanged } from './workoutHistory'

const getDashboardMock = vi.mocked(getDashboard)

describe('workoutHistoryChanged', () => {
  beforeEach(() => {
    getDashboardMock.mockReset()
    getDashboardMock.mockResolvedValue(undefined)
    cacheWorkoutHistory()
  })

  test('drops every cache built from the workout history', () => {
    workoutHistoryChanged()

    expect(workoutHistoryCached()).toBe(false)
  })

  test('reloads the dashboard', () => {
    workoutHistoryChanged()

    expect(getDashboardMock).toHaveBeenCalledOnce()
  })

  test('swallows a dashboard that fails to reload', async () => {
    getDashboardMock.mockRejectedValue(new Error('offline'))

    expect(() => workoutHistoryChanged()).not.toThrow()
    await vi.waitFor(() => expect(getDashboardMock).toHaveBeenCalled())
  })
})
