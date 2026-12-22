// Vitest setup (vite.config.ts · test.setupFiles): runs before every test file. Node-environment
// files have no window and get nothing. A jsdom file gets:
// - `matchMedia`, which jsdom does not implement and every surface that asks `useIsPhone` or the
//   pointer type calls: one that matches no query at all, not even `(pointer: fine)`. A test that
//   needs a query to match calls `stubMatchMedia` (./dom.test-utils).
// - 4 s instead of 1 s for Testing Library's `findBy…` / `waitFor`: they still answer at once, but
//   on a busy CI runner a dialog's answer took more than the default (22.12.2026).
// - a few empty tasks after its last test. The final unmount closes the open layers, and their
//   history entry is taken back a task later (lib/overlays/layer · scheduleSync, then the walk's
//   own popstate) – after jsdom is gone that threw «window is not defined» into the whole run.
import { configure } from '@testing-library/react'
import { afterAll } from 'vitest'
import { staticMediaList } from './mediaList'

// the real clock, whatever a test file leaves faked
const later = setTimeout

if (typeof window !== 'undefined') {
  window.matchMedia = (query: string) => staticMediaList(query, false)
  configure({ asyncUtilTimeout: 4000 })
  afterAll(async () => {
    for (let task = 0; task < 5; task++) await new Promise((done) => { later(done, 0) })
  })
}
