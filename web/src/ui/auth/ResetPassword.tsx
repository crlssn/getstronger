import { create } from '@bufbuild/protobuf'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useSearchParams } from 'react-router-dom'

import { consumeRequestError, updatePassword } from '@/http/requests'
import posthog from '@/posthog'
import { UpdatePasswordRequestSchema } from '@/proto/api/v1/auth_service_pb'
import { selectAuthorised, useAuthStore } from '@/stores/auth'
import { useConfirmationStore } from '@/stores/confirmation'
import { useMutationQueueStore } from '@/stores/mutationQueue'
import { useToastStore } from '@/stores/toasts'
import { AppButton } from '@/ui/components/AppButton'
import { AppInlineError } from '@/ui/components/AppInlineError'
import { AppPasswordInput } from '@/ui/components/AppPasswordInput'

import styles from './auth.module.css'

/** Chooses a new password from an emailed link, signed in or not. */
export const ResetPassword = () => {
  const { t } = useTranslation()
  const authorised = useAuthStore(selectAuthorised)
  const navigate = useNavigate()
  const [params] = useSearchParams()

  const [password, setPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()

  /**
   * Syncs what was saved offline, and asks before losing what would not go.
   *
   * The reset ends the session the queue replays with, and signing out empties
   * the queue, so this has to come first.
   */
  const settleQueue = async (): Promise<boolean> => {
    if (!authorised) return true

    await useMutationQueueStore.getState().flush()
    const count = useMutationQueueStore.getState().pending.length
    if (count === 0) return true

    return useConfirmationStore.getState().confirm({
      title: t('auth.recovery.unsyncedTitle'),
      body: t('auth.recovery.unsyncedBody', { count }),
      confirmLabel: t('auth.recovery.unsyncedConfirm'),
      destructive: true,
    })
  }

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submitting) return

    setSubmitting(true)
    setError(undefined)
    let res
    try {
      if (!(await settleQueue())) return
      res = await updatePassword(
        create(UpdatePasswordRequestSchema, {
          password,
          passwordConfirmation,
          token: params.get('token') ?? '',
        }),
      )
    } finally {
      setSubmitting(false)
    }
    if (!res) {
      setError(consumeRequestError() ?? t('common.somethingWentWrong'))
      return
    }

    posthog.capture('password_reset_completed')
    useToastStore.getState().success(t('auth.recovery.resetDone'))
    // A session still held would have the guard on /login send it Home.
    void navigate(authorised ? '/logout' : '/login')
  }

  return (
    <section className={styles.view}>
      <header className={styles.intro}>
        <p className={styles.eyebrow}>{t('auth.recovery.secureEyebrow')}</p>
        {/* Signed in, the nav bar above already says this. */}
        {!authorised && <h1>{t('auth.recovery.chooseTitle')}</h1>}
        <p>{t('auth.recovery.chooseIntro')}</p>
      </header>

      <form className={styles.form} method="POST" onSubmit={(event) => void onSubmit(event)}>
        <AppPasswordInput
          id="password"
          name="password"
          label={t('auth.recovery.newPassword')}
          autoComplete="new-password"
          required
          value={password}
          onValueChange={setPassword}
        />

        <AppPasswordInput
          id="passwordConfirmation"
          name="passwordConfirmation"
          label={t('auth.recovery.confirmNewPassword')}
          autoComplete="new-password"
          required
          value={passwordConfirmation}
          onValueChange={setPasswordConfirmation}
        />

        {error && <AppInlineError>{error}</AppInlineError>}

        <AppButton
          type="submit"
          colour="primary"
          size="lg"
          className="mt-2"
          disabled={submitting}
          aria-busy={submitting || undefined}
        >
          {submitting ? t('auth.recovery.updatingPassword') : t('auth.recovery.updatePassword')}
        </AppButton>
      </form>
    </section>
  )
}
