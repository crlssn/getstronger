import { Code, ConnectError } from '@connectrpc/connect'

import { isConnectivityError } from '@/http/offlineCache'
import type { CreateWorkoutRequest } from '@/proto/api/v1/workout_service_pb'

/** How long a save may take before it is given up on, and queued if it can be. */
export const saveDeadline = { timeoutMs: 15_000 }

// Half a megabyte per recorded hour, sent from wherever the run ended. The
// server reads a body for 150 seconds, so this has to stay below that.
const recordingDeadline = { timeoutMs: 120_000 }

export const workoutDeadline = (request: CreateWorkoutRequest) =>
  request.recordingJson ? recordingDeadline : saveDeadline

/**
 * True when a save ended without the backend's verdict, so it is worth sending
 * again. One that timed out may have landed: its key is what makes that safe.
 */
export const isUndelivered = (error: unknown): boolean =>
  isConnectivityError(error) ||
  (error instanceof ConnectError && error.code === Code.DeadlineExceeded)
