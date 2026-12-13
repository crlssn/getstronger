import type { PaceReferenceChoice } from '@/utils/pacing'

import { DistanceUnit, WeightUnit } from '@/proto/api/v1/shared_pb'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'

import { migratedStorage } from '@/stores/persistence'
import { normalizeDistanceUnit } from '@/utils/distanceUnits'
import { defaultCueLead, normalizeCueLead } from '@/utils/intervalCue'
import { normalizeWeightUnit } from '@/utils/weightUnits'

/** The preferences the account holds on the server, as `User` carries them. */
interface ServerPreferences {
  weightUnit: WeightUnit
  distanceUnit: DistanceUnit
  autofillSets: boolean
  autoPause: boolean
}

interface PreferencesState {
  weightUnit: WeightUnit
  distanceUnit: DistanceUnit
  autofillSets: boolean
  autoPause: boolean
  /** Seconds of warning before an interval ends; 0 sounds nothing. */
  intervalCueLeadSeconds: number
  /** Whether an interval is called at its midpoint, with the pace held so far. */
  halfwayCue: boolean
  paceReference: PaceReferenceChoice
  setWeightUnit: (unit?: WeightUnit) => void
  setDistanceUnit: (unit?: DistanceUnit) => void
  setAutofillSets: (enabled?: boolean) => void
  setAutoPause: (enabled?: boolean) => void
  setIntervalCueLeadSeconds: (seconds?: number) => void
  setHalfwayCue: (enabled?: boolean) => void
  setPaceReference: (reference: PaceReferenceChoice) => void
  /**
   * Copies the account's preferences into the cache, unless one changed since
   * `asked` was read when the request went out: that change is newer.
   */
  applyServerPreferences: (asked: ServerPreferences, account: ServerPreferences) => void
  reset: () => void
}

const defaults = {
  weightUnit: WeightUnit.KILOGRAMS,
  distanceUnit: DistanceUnit.KILOMETERS,
  // Off unless the account asked for it: a value nobody typed is a surprise,
  // so the workout screen only prefills when this is true.
  autofillSets: false,
  // Off unless the account asked for it too: a clock that stops on its own is
  // a surprise to anyone who did not ask a recording to hold itself.
  autoPause: false,
  intervalCueLeadSeconds: defaultCueLead,
  // Off unless the account asked for it: a voice halfway through an interval
  // nobody asked to have halved is a surprise mid-run.
  halfwayCue: false,
  // Which session a recording is paced against. Off unless the account asked
  // for it: a note in the ear nobody asked for is a surprise mid-run.
  paceReference: 'off' as PaceReferenceChoice,
}

// Cached locally so the UI has an immediate value while `getCurrentUser`
// resolves, and so a device keeps working with the last-known preference
// when offline. The server's `User` remains the source of truth for the units,
// autofill and auto-pause: screens that read it refresh this cache through
// `applyServerPreferences`. The interval cue, halfway cue and pace reference
// have no field on the server and are only ever this device's.
export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set, get) => ({
      ...defaults,

      setWeightUnit: (unit) => set({ weightUnit: normalizeWeightUnit(unit) }),
      setDistanceUnit: (unit) => set({ distanceUnit: normalizeDistanceUnit(unit) }),
      setAutofillSets: (enabled) => set({ autofillSets: enabled ?? false }),
      setAutoPause: (enabled) => set({ autoPause: enabled ?? false }),
      setIntervalCueLeadSeconds: (seconds) =>
        set({ intervalCueLeadSeconds: normalizeCueLead(seconds) }),
      setHalfwayCue: (enabled) => set({ halfwayCue: enabled ?? false }),
      setPaceReference: (reference) => set({ paceReference: reference }),

      applyServerPreferences: (asked, account) => {
        const current = get()
        // A change made while the request was out is already on its way to
        // the server; writing the older answer back would revert it.
        if (
          current.weightUnit !== asked.weightUnit ||
          current.distanceUnit !== asked.distanceUnit ||
          current.autofillSets !== asked.autofillSets ||
          current.autoPause !== asked.autoPause
        ) {
          return
        }

        set({
          weightUnit: normalizeWeightUnit(account.weightUnit),
          distanceUnit: normalizeDistanceUnit(account.distanceUnit),
          autofillSets: account.autofillSets,
          autoPause: account.autoPause,
        })
      },

      reset: () => set(defaults),
    }),
    {
      name: 'preferences',
      storage: migratedStorage(),
      partialize: ({
        weightUnit,
        distanceUnit,
        autofillSets,
        autoPause,
        intervalCueLeadSeconds,
        halfwayCue,
        paceReference,
      }) => ({
        weightUnit,
        distanceUnit,
        autofillSets,
        autoPause,
        intervalCueLeadSeconds,
        halfwayCue,
        paceReference,
      }),
    },
  ),
)
