import type { ExerciseMetric } from '@/proto/api/v1/shared_pb'

import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { libraryName } from '@/exercises/library'
import { listExerciseTags } from '@/http/requests'
import { resolveLocale } from '@/i18n'
import { AppButton } from '@/ui/components/AppButton'
import { AppFormFooter } from '@/ui/components/AppFormFooter'
import { AppInput } from '@/ui/components/AppInput'
import { AppOptionalAction } from '@/ui/components/AppOptionalAction'
import { ExerciseLibrarySheet } from '@/ui/exercises/ExerciseLibrarySheet'
import { ExerciseMeasurementSettings } from '@/ui/exercises/ExerciseMeasurementSettings'
import { ExerciseTagsInput } from '@/ui/exercises/ExerciseTagsInput'
import styles from './ExerciseForm.module.css'

export interface ExerciseFormValues {
  name: string
  metrics: ExerciseMetric[]
  tags: string[]
}

interface Props {
  values: ExerciseFormValues
  onChange: (values: ExerciseFormValues) => void
  onSubmit: () => void
  submitLabel: string
  /** Whether what the exercise measures is settled by sets already logged. */
  metricsLocked?: boolean
  /**
   * Whether the form offers the exercise library to pick from. Creating an
   * exercise does; renaming one that already has history does not.
   */
  offerLibrary?: boolean
  /** Whether a submit is in flight, which holds the button until it settles. */
  saving?: boolean
  /** Why the last save failed, rendered inline beside the submit. */
  error?: string
}

/**
 * The fields an exercise is made of, shared by creating one and editing one.
 *
 * It owns no exercise of its own — the screen above it decides what happens on
 * submit, and whether that is a create or an update.
 */
export const ExerciseForm = ({
  values,
  onChange,
  onSubmit,
  submitLabel,
  metricsLocked = false,
  offerLibrary = false,
  saving = false,
  error,
}: Props) => {
  const { t, i18n } = useTranslation()
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [tagsOpen, setTagsOpen] = useState(values.tags.length > 0)
  const [libraryOpen, setLibraryOpen] = useState(false)

  useEffect(() => {
    const load = async () => setSuggestions(await listExerciseTags())
    void load()
  }, [])

  const update = (changes: Partial<ExerciseFormValues>) => onChange({ ...values, ...changes })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      {/* The screen's first-class field: overline label on the canvas, the
          standard input under it, no panel of its own. */}
      <AppInput
        className={styles.name}
        variant="hero"
        label={t('exercise.name')}
        value={values.name}
        type="text"
        required
        onChange={(event) => update({ name: event.target.value })}
      />

      {/* The library is a shortcut past the whole form, so it sits under the
          field it fills rather than competing with the pinned submit. */}
      {offerLibrary && (
        <AppButton
          className={styles.library}
          type="button"
          colour="secondary"
          onClick={() => setLibraryOpen(true)}
        >
          {t('exercise.library.open')}
        </AppButton>
      )}

      {libraryOpen && (
        <ExerciseLibrarySheet
          onClose={() => setLibraryOpen(false)}
          onPick={(entry) => {
            // Filled in, not settled: every field the entry touched is still
            // the reader's to change before they save.
            if (entry.tags.length) setTagsOpen(true)
            update({
              name: libraryName(entry, resolveLocale([i18n.language])),
              metrics: [...entry.metrics],
              tags: [...entry.tags],
            })
            setLibraryOpen(false)
          }}
        />
      )}

      <ExerciseMeasurementSettings
        metrics={values.metrics}
        onMetricsChange={(metrics) => update({ metrics })}
        metricsLocked={metricsLocked}
      />

      {/* Collapsed until wanted: most exercises ship without tags, and an open
          input suggests the form is waiting for one. An exercise that already
          has tags opens with them showing. */}
      {tagsOpen ? (
        <>
          <h2 className={styles.sectionTitle}>{t('exercise.form.tags')}</h2>
          <ExerciseTagsInput
            value={values.tags}
            onChange={(tags) => update({ tags })}
            suggestions={suggestions}
          />
        </>
      ) : (
        <AppOptionalAction label={t('exercise.form.addTags')} onClick={() => setTagsOpen(true)} />
      )}

      {/* Pinned rather than parked at the end of the scroll, where the tab
          bar sliced it in half. */}
      <AppFormFooter error={error}>
        <AppButton type="submit" colour="primary" size="lg" disabled={saving}>
          {submitLabel}
        </AppButton>
      </AppFormFooter>
    </form>
  )
}
