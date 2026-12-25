import type { PlaywrightTestConfig } from '@playwright/test'

// CI's browser suites: which ordinary specs run together on ONE isolated stack (its own database,
// app and fake fleet, one browser worker). ci.yml · `e2e` names each suite in exactly one job, and
// scripts/check-e2e-suites.mjs holds both halves: every case is in exactly one suite, every suite
// is in the workflow.
//
// Split by measured time (runs of 24.12.2026, seconds on a GitHub runner in brackets): the longest
// suite is what the whole check waits for, so a suite aims at 50–75 s alone on a runner; ci.yml puts
// three together. A new spec goes to `core` by itself; when that grows past the others, move a file.
// Never give one stack a second worker instead: the specs of a suite share its Einsätze and its fleet.

type Project = NonNullable<PlaywrightTestConfig['projects']>[number]
type Part = Pick<Project, 'testMatch' | 'testIgnore' | 'grep' | 'grepInvert'>
/** what a suite takes, per Playwright project (playwright.config.ts · projects) */
type Suite = Partial<Record<'chromium' | 'webkit' | 'touch-tablet' | 'touch-phone', Part>>

const spec = (...names: string[]) => names.map((n) => `**/${n}.spec.ts`)
/** half of the field scenario's time in one test (48 of 104) */
const THREE_DEVICES = /three devices on one login/
/** worst-case-text.spec.ts runs on a phone (68) and on tablets (42) */
const TEXT_PHONE = /worst-case text on the phone/

const NAMED = {
  // the Übung's drill (56); its long run has a stack of its own
  field: { chromium: { testMatch: spec('field-scenario'), grepInvert: THREE_DEVICES } },
  // (48 + 23) the drill on three devices, then the Objektbesuche
  'field-visits': { chromium: { testMatch: spec('field-scenario', 'object-visits'), grep: [THREE_DEVICES, /object-visits\.spec\.ts/] } },
  // (37 + 29) the one suite that needs WebKit
  engines: {
    webkit: { testMatch: spec('smoke') },
    'touch-tablet': { testMatch: spec('touch') },
    'touch-phone': { testMatch: spec('touch') },
  },
  // (68)
  'text-phone': { chromium: { testMatch: spec('worst-case-text'), grep: TEXT_PHONE } },
  // (42 + 36)
  'text-tablet': { chromium: { testMatch: spec('worst-case-text', 'smoke'), grepInvert: TEXT_PHONE } },
  // (70)
  alert: { chromium: { testMatch: spec('alert-over-map-controls') } },
  // (51)
  nodes: { chromium: { testMatch: spec('node-pad-tap') } },
  // (57)
  flows: { chromium: { testMatch: spec('workspace-flows') } },
  // (55)
  follow: { chromium: { testMatch: spec('live-follow') } },
  // (39 + 30)
  photo: { chromium: { testMatch: spec('tafel-photo', 'open-writes') } },
  // (42 + 14 + 12 + 9)
  back: { chromium: { testMatch: spec('back-closes-layer', 'lazy-offline', 'login-fit', 'blink-force-dark') } },
} satisfies Record<string, Suite>

const taken = Object.values<Suite>(NAMED).flatMap((s) => s.chromium?.testMatch ?? []) as string[]

export const SUITES: Record<string, Suite> = {
  ...NAMED,
  // every other chromium spec (45), a new one included
  core: { chromium: { testIgnore: [...spec('touch'), ...taken] } },
}

// «Performance» walks its journeys (journeys.journey.ts) in three parts, each alone on a runner, on a
// stack of its own, with the calibration of ITS runner: PERF_PART picks one. In one row they took
// 230 s, the longest thing in CI once the suites above were split. Seconds of 24.12.2026 in brackets.
// Every part begins as the whole row does, with the calibration and the cold start (8): the journeys
// after it were measured on a stack that had been used. Only `idle` reports the cold start (ci.yml).
const OPENING = /calibration:|cold start:/
const IDLE = /idle:/ // (69)
const TAPS = /surface tour:|phone tabs:|trupps:/ // (22 + 20 + 35)
export const JOURNEY_PARTS: Record<string, Pick<Project, 'grep' | 'grepInvert'>> = {
  idle: { grep: [OPENING, IDLE] },
  taps: { grep: [OPENING, TAPS] },
  // (18 + 26 + 33) every other journey, a new one included
  edits: { grepInvert: [IDLE, TAPS] },
}
