// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useLinkRecovery } from './useLinkRecovery'

afterEach(cleanup)

const Notice = ({ offline, onRetry }: { offline: boolean; onRetry: () => void }) => {
  useLinkRecovery(offline, onRetry)
  return null
}

/** The network returns in the very commit that shows the notice, before any passive effect runs. */
const Page = (props: { offline: boolean; onRetry: () => void }) => {
  useLayoutEffect(() => { window.dispatchEvent(new Event('online')) })
  return <Notice {...props} />
}

it('hears the network from the moment the notice shows, and not once the link is refused', () => {
  const onRetry = vi.fn()
  const { rerender } = render(<Page offline onRetry={onRetry} />)
  expect(onRetry).toHaveBeenCalledTimes(1)
  rerender(<Page offline={false} onRetry={onRetry} />)
  expect(onRetry).toHaveBeenCalledTimes(1)
})
