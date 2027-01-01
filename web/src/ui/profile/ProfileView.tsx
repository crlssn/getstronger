import type { User } from '@/proto/api/v1/shared_pb'

import { BellIcon, ChevronRightIcon } from '@heroicons/react/24/outline'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'

import { getCurrentUser, updateUserAutofillSets, updateUserAutoPause } from '@/http/requests'
import { localeNames } from '@/i18n'
import { previewHalfway } from '@/native/audioPreview'
import { useAnnouncementsStore, volumeLabelKey } from '@/stores/announcements'
import { useAuthStore } from '@/stores/auth'
import { useDashboardStore } from '@/stores/dashboard'
import { selectLocale, useLocaleStore } from '@/stores/locale'
import { useNotificationStore } from '@/stores/notifications'
import { usePreferencesStore } from '@/stores/preferences'
import { paceToneLabelKey } from '@/utils/pacing'
import { themeLabelKey } from '@/theme'
import { AppErrorState } from '@/ui/components/AppErrorState'
import { AppIconButton } from '@/ui/components/AppIconButton'
import { AppListRow } from '@/ui/components/AppListRow'
import { AppPageHeader } from '@/ui/components/AppPageHeader'
import { AppPreferenceRow } from '@/ui/components/AppPreferenceRow'
import { AppSkeleton } from '@/ui/components/AppSkeleton'
import { AppSwitch } from '@/ui/components/AppSwitch'
import { distanceUnitLabel } from '@/utils/distanceUnits'
import { formatDistanceIn } from '@/utils/exerciseMeasurements'
import { examplePaceSeconds, halfwayPhrase, halfwaySaid, paceWords } from '@/utils/halfwayCue'
import { handle, initials } from '@/utils/names'
import { formatNumber } from '@/utils/numbers'
import { weightUnitLabel } from '@/utils/weightUnits'
import { usePreferenceSave } from './preferenceSave'
import styles from './ProfileView.module.css'

// Past this the badge is wider than the icon it sits on.
const maxBadgeCount = 99

/** The Me tab: who you are, how you are doing, and what you can change. */
export const ProfileView = () => {
  const { t } = useTranslation()

  const unreadCount = useNotificationStore((state) => state.unreadCount)
  const dashboard = useDashboardStore((state) => state.dashboard)
  const dashboardFailed = useDashboardStore((state) => state.failed)
  const weightUnit = usePreferencesStore((state) => state.weightUnit)
  const distanceUnit = usePreferencesStore((state) => state.distanceUnit)
  const autofillSets = usePreferencesStore((state) => state.autofillSets)
  const autoPause = usePreferencesStore((state) => state.autoPause)
  const cueLead = usePreferencesStore((state) => state.intervalCueLeadSeconds)
  const halfwayCue = usePreferencesStore((state) => state.halfwayCue)
  const volume = useAnnouncementsStore((state) => state.volume)
  const paceReference = usePreferencesStore((state) => state.paceReference)
  const locale = useLocaleStore(selectLocale)
  const theme = useLocaleStore((state) => state.theme)

  const [user, setUser] = useState<User>()
  const [failed, setFailed] = useState(false)

  const { save, saving, failureOn } = usePreferenceSave()

  const load = useCallback(async () => {
    // A deletion on the account screen swaps the signed-in shell for the guest
    // one, which remounts this tab under it. There is no longer a user to ask
    // about, and asking for an empty id answers with a validation error the
    // person reads as a failed deletion.
    const { userId } = useAuthStore.getState()
    if (!userId) return

    const asked = usePreferencesStore.getState()
    const [response] = await Promise.all([
      getCurrentUser(userId),
      useDashboardStore.getState().load(),
      useNotificationStore.getState().refreshUnreadNotifications(),
    ])
    if (!response?.user) {
      setFailed(true)
      return
    }

    setFailed(false)
    setUser(response.user)

    // A preference changed while this was out is the newer of the two answers,
    // and it is already on its way to the server. The cache outlives this tab,
    // so the change can have come from the screen the tab was left for —
    // writing the older one back would revert it here and everywhere else
    // reading the same cache.
    const preferences = usePreferencesStore.getState()
    if (
      preferences.weightUnit !== asked.weightUnit ||
      preferences.distanceUnit !== asked.distanceUnit ||
      preferences.autofillSets !== asked.autofillSets ||
      preferences.autoPause !== asked.autoPause
    ) {
      return
    }

    preferences.setWeightUnit(response.user.weightUnit)
    preferences.setDistanceUnit(response.user.distanceUnit)
    preferences.setAutofillSets(response.user.autofillSets)
    preferences.setAutoPause(response.user.autoPause)
  }, [])

  useEffect(() => {
    const initialLoad = async () => {
      await load()
    }
    void initialLoad()
  }, [load])

  // The tab has no list to fall back to, so an unanswered fetch used to leave
  // the whole page pulsating with no way to ask again.
  if (failed) return <AppErrorState onRetry={() => void load()} />
  // Still fetching — or the account was just deleted, and the guest shell is
  // swapping in under a tab that no longer has a user to ask about.
  if (!user) return <AppSkeleton />

  // The handle and the action on one line, where the email address used to
  // have a line of its own: it can only be read and changed on the account
  // screen, so the card spent a line repeating something nobody could act on.
  // handle() answers an unloaded username with an empty string, which would
  // otherwise open the line with a separator standing on its own.
  const identityLine = [handle(user.username), t('profile.editProfile')].filter(Boolean).join(' · ')

  return (
    <div className={styles.profileStack}>
      {/* A tab root opens with its own large title. This one used to open
          straight onto a card, which left it the only tab without one. */}
      <AppPageHeader
        title={t('profile.heading')}
        // Beside the title, where the home tab keeps its search: the bell is
        // the tab's one action rather than something the profile card owns,
        // and inside the card it floated against the middle of three lines
        // with nothing to align to.
        action={
          <span className={styles.notificationSlot}>
            <AppIconButton
              icon={BellIcon}
              label={
                unreadCount > 0
                  ? t('profile.notificationsUnread', { count: unreadCount })
                  : t('profile.notifications')
              }
              to="/notifications"
              tone="raised"
            />
            {unreadCount > 0 && (
              <span className={styles.notificationBadge} aria-hidden="true">
                {unreadCount > maxBadgeCount ? `${maxBadgeCount}+` : unreadCount}
              </span>
            )}
          </span>
        }
      />

      {/* Who you are and how the week went, in one card: two cards said one
          thing between them, and the seam cost a block of page to a rule. */}
      <section className={styles.profileCard}>
        {/* The whole row goes to the account screen, rather than a pencil
            under the name with 300px of dead card beside it. The row is drawn
            here rather than with <AppListRow> because the name is the card's
            heading and that component's title is a <strong> in an <li>. */}
        <Link className={styles.identityRow} to="/settings/account">
          <div className={styles.avatar}>{initials(user.name)}</div>
          <div className={styles.identity}>
            <h2>{user.name}</h2>
            <p>{identityLine}</p>
          </div>
          <ChevronRightIcon className={styles.chevron} aria-hidden="true" />
        </Link>

        {/* Zeros for a dashboard that never arrived would read as an emptied
            account; figures already held outlive a failed refresh. */}
        {dashboardFailed && !dashboard ? (
          <AppErrorState
            compact
            className={styles.statsError}
            onRetry={() => void useDashboardStore.getState().load()}
          />
        ) : (
          <section className={styles.statsStrip} aria-label={t('profile.trainingSummary')}>
            <article>
              {/* The lifetime total, not recentWorkouts.length — that list is a
                  three-workout preview. */}
              <strong>{formatNumber(dashboard?.workoutCount ?? 0)}</strong>
              <small>{t('profile.workouts')}</small>
            </article>
            <article>
              <strong>{formatNumber(dashboard?.personalBests.length ?? 0)}</strong>
              <small>{t('profile.records')}</small>
            </article>
            {/* Two figures scoped to the same week stand side by side, so each
                names itself rather than both reading "this week". */}
            <article>
              <strong>
                {formatNumber(dashboard?.volumeThisWeek ?? 0)} {t('common.kg')}
              </strong>
              <small>{t('profile.volumeThisWeek')}</small>
            </article>
            <article>
              {/* The dashboard reports kilometres whatever the sets were entered
                  in; this is one of the places the athlete's own unit is read
                  back. */}
              <strong>{formatDistanceIn(dashboard?.distanceThisWeek ?? 0, distanceUnit)}</strong>
              <small>{t('profile.distanceThisWeek')}</small>
            </article>
          </section>
        )}
      </section>

      <ul className={styles.settingsList}>
        <AppListRow to="/progress" title={t('profile.progress')} meta={t('profile.progressBody')} />
        <AppListRow
          to={`/users/${user.id}`}
          title={t('profile.publicProfile')}
          meta={t('profile.publicProfileBody')}
        />
        <AppListRow
          to="/privacy"
          title={t('profile.privacyPolicy')}
          meta={t('profile.privacyPolicyBody')}
        />
      </ul>

      {/* Each setting is a screen of its own, and what a row says under its
          name is what that setting is set to — the value nobody should have to
          open anything to read. A description would say less: "kg · km" names
          the units and answers what the screen behind it is for. */}
      <section className={styles.settingsGroup} aria-label={t('settings.section')}>
        <h2>{t('settings.section')}</h2>
        <ul className={styles.settingsList}>
          <AppListRow
            to="/settings/units"
            title={t('settings.units')}
            meta={`${weightUnitLabel(weightUnit)} · ${distanceUnitLabel(distanceUnit)}`}
          />
          <AppListRow
            to="/settings/language"
            title={t('settings.language')}
            meta={localeNames[locale]}
          />
          {/* The mode rather than the palette it resolves to: "Device
              appearance" is the setting, and which palette that means today
              is the picker's detail to give. */}
          <AppListRow
            to="/settings/appearance"
            title={t('settings.appearance')}
            meta={t(theme === undefined ? 'settings.appearanceSystem' : themeLabelKey[theme])}
          />
          {/* The lead a recording gives before an interval ends, which only
              the phone in a pocket can act on — so the row reads it back. */}
          <AppListRow
            to="/settings/interval-cue"
            title={t('settings.intervalCue')}
            meta={
              cueLead === 0
                ? t('settings.intervalCueOff')
                : t('settings.intervalCueLead', { count: cueLead })
            }
          />
          {/* The level the recording screen's pill cycles, findable from here
              too: a pill that reads "Full" beside GPS passes for a status. */}
          <AppListRow
            to="/settings/announcements"
            title={t('settings.announcements')}
            meta={t(volumeLabelKey[volume])}
          />
          {/* Three choices rather than a yes and a no, so a screen of its own;
              the row reads the choice back. */}
          <AppListRow
            to="/settings/pace-tones"
            title={t('settings.paceTones')}
            meta={t(paceToneLabelKey[paceReference])}
          />
          {/* The one row with no value to show: the card at the top of the tab
              is already the name, the username and the address it would
              repeat, so this says what is behind it instead. */}
          <AppListRow
            to="/settings/account"
            title={t('settings.account')}
            meta={t('settings.accountBody')}
          />

          {/* A boolean is a switch, not an Off/On segmented: two segments
              spelling out a yes and a no is a control wearing the costume of a
              choice between things. One tap, so it stays on the row rather
              than behind a screen of its own. */}
          <li>
            <AppPreferenceRow
              title={t('profile.autofillSets')}
              body={t('profile.autofillSetsBody')}
              error={failureOn('autofill')}
              control={
                <AppSwitch
                  checked={autofillSets}
                  disabled={saving('autofill')}
                  label={t('profile.autofillSets')}
                  onChange={(enabled) =>
                    void save(
                      'autofill',
                      autofillSets,
                      enabled,
                      usePreferencesStore.getState().setAutofillSets,
                      () => updateUserAutofillSets(enabled),
                      {
                        updated: t('profile.autofillSetsUpdated'),
                        failed: t('profile.autofillSetsUpdateFailed'),
                      },
                    )
                  }
                />
              }
            />
          </li>

          {/* The device's alone, like the interval cue, so no save to fail —
              and like every other sound setting, turning it on says what it
              will say. The pace in the example is a round one nobody will
              mistake for a measurement. */}
          <li>
            <AppPreferenceRow
              title={t('profile.halfwayCue')}
              body={t('profile.halfwayCueBody')}
              control={
                <AppSwitch
                  checked={halfwayCue}
                  label={t('profile.halfwayCue')}
                  onChange={(enabled) => {
                    usePreferencesStore.getState().setHalfwayCue(enabled)
                    previewHalfway(
                      halfwaySaid(
                        halfwayPhrase(t, distanceUnit),
                        examplePaceSeconds,
                        paceWords(t),
                        distanceUnit,
                      ),
                      enabled,
                      volume,
                    )
                  }}
                />
              }
            />
          </li>

          {/* Beside the prefill rather than behind the recorder: it changes
              what a session does before there is a session to change it on. */}
          <li>
            <AppPreferenceRow
              title={t('profile.autoPause')}
              body={t('profile.autoPauseBody')}
              error={failureOn('autoPause')}
              control={
                <AppSwitch
                  checked={autoPause}
                  disabled={saving('autoPause')}
                  label={t('profile.autoPause')}
                  onChange={(enabled) =>
                    void save(
                      'autoPause',
                      autoPause,
                      enabled,
                      usePreferencesStore.getState().setAutoPause,
                      () => updateUserAutoPause(enabled),
                      {
                        updated: t('profile.autoPauseUpdated'),
                        failed: t('profile.autoPauseUpdateFailed'),
                      },
                    )
                  }
                />
              }
            />
          </li>
        </ul>
      </section>

      {/* Logging out is not a setting: it is the one thing on this tab done in
          a single tap, and it stays a row of its own rather than a screen. */}
      <ul className={styles.settingsList}>
        <AppListRow to="/logout" title={t('auth.logout')} meta={t('profile.logoutBody')} />
      </ul>
    </div>
  )
}
