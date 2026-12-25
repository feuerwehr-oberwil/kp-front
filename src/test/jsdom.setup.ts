// Vitest setup (vitest.config.ts · test.setupFiles): runs before every test file. Node-environment
// files have no window and get nothing. A jsdom file gets:
// - `matchMedia`, which jsdom does not implement and every surface that asks `useIsPhone` or the
//   pointer type calls: one that matches no query at all, not even `(pointer: fine)`. A test that
//   needs a query to match calls `stubMatchMedia` (./dom.test-utils).
// - 4 s instead of 1 s for Testing Library's `findBy…` / `waitFor`: they still answer at once, but
//   on a busy CI runner a dialog's answer took more than the default (22.12.2026).
// - its own document behind Testing Library's `screen`. The library binds `screen` to the body of
//   the moment it is imported, and a worker imports it once for many files (scripts/unit-pool.ts).
// - React without owner stacks: in development every `<Element>` takes a stack trace, so that a
//   React warning can name who created it. That was a quarter to 40 % of the time of the large
//   component tests (25.12.2026). React stops by itself after 10,000 elements a second, and this
//   tells it that they are used up. Warnings still come, with the component stack.
// - a `mouseup` at its end. React notes per process that the mouse is down and sends no `onSelect`
//   until it is up again: a test that only presses would silence it for the next file.
// - an unmount of what its last test left on the page, then a few empty tasks. A hook that is still
//   mounted answers a late read after jsdom is gone, and the final unmount closes the open layers,
//   whose history entry is taken back a task later (lib/overlays/layer · scheduleSync, then the
//   walk's own popstate) – both threw «window is not defined» into the whole run.
import * as React from 'react'
import { cleanup, configure, render, screen, within } from '@testing-library/react'
import { afterAll } from 'vitest'
import { staticMediaList } from './mediaList'

// the real clock, whatever a test file leaves faked
const later = setTimeout

if (typeof window !== 'undefined') {
  window.matchMedia = (query: string) => staticMediaList(query, false)
  configure({ asyncUtilTimeout: 4000 })
  Object.assign(screen, within(document.body))
  const { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: internals } = React as unknown as Record<string, object>
  Object.defineProperty(internals, 'recentlyCreatedOwnerStacks', { configurable: true, get: () => 1e4, set() {} })
  afterAll(async () => {
    render(null).container.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    cleanup()
    for (let task = 0; task < 5; task++) await new Promise((done) => { later(done, 0) })
  })
}
