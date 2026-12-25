// @vitest-environment jsdom
import { act } from '@testing-library/react'
import { it } from 'vitest'

// React waits for the end of this act() for as long as the process lives
it('hangs in act', { timeout: 100 }, async ({ task }) => {
  Object.assign(task.meta, { pid: process.pid })
  await act(() => new Promise(() => {}))
})
