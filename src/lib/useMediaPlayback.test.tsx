// @vitest-environment jsdom
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useMediaPlayback } from './useMediaPlayback'

function Probe({ rate, muted }: { rate: number; muted: boolean }) {
  return <video ref={useMediaPlayback<HTMLVideoElement>(rate, muted)} />
}

describe('useMediaPlayback', () => {
  it('puts the element on the bar\'s speed and sound, and follows a change', () => {
    const { container, rerender } = render(<Probe rate={1.25} muted />)
    const video = container.querySelector('video')
    expect([video?.playbackRate, video?.muted]).toEqual([1.25, true])
    rerender(<Probe rate={1.5} muted={false} />)
    expect([video?.playbackRate, video?.muted]).toEqual([1.5, false])
  })
})
