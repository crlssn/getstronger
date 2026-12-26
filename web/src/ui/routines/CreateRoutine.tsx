import type { Exercise } from '@/proto/api/v1/shared_pb'
import type { DraftGroup } from '@/utils/routineGroups'

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { consumeRequestError, consumeRequestOffline, createRoutine } from '@/http/requests'
import posthog from '@/posthog'
import { draftRoutine, queueRoutineCreate } from '@/stores/pendingRoutines'
import { useToastStore } from '@/stores/toasts'
import { RoutineForm } from '@/ui/routines/RoutineForm'
import { randomUUID } from '@/utils/randomUUID'
import { useLeave } from '@/utils/useLeave'

export const CreateRoutine = () => {
  const { t } = useTranslation()
  const leave = useLeave()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  const onSave = async (
    name: string,
    exerciseIds: string[],
    groups: DraftGroup[],
    exercises: Exercise[],
  ) => {
    setSaving(true)
    setError(undefined)
    try {
      const id = randomUUID()
      const response = await createRoutine(name, exerciseIds, groups, id)
      if (!response) {
        const message = consumeRequestError()
        if (consumeRequestOffline()) {
          queueRoutineCreate(draftRoutine(id, name, exercises, groups))
          posthog.capture('routine_created', { offline: true })
          useToastStore.getState().success(t('routine.form.createdOffline'))
          await leave('/routines')
          return
        }

        setError(message ?? t('common.somethingWentWrong'))
        return
      }

      posthog.capture('routine_created')
      useToastStore.getState().success(t('routine.form.created'))
      await leave('/routines')
    } finally {
      setSaving(false)
    }
  }

  return (
    <RoutineForm
      // Only a new routine is offered a starting shape; an existing one
      // already has the blocks it was built with.
      startable
      submitLabel={t('routine.form.create')}
      saving={saving}
      error={error}
      onSave={(...values) => void onSave(...values)}
    />
  )
}
