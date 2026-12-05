// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { AudioPlayerSheet, loadReplayBar, ReplayBar } from './lazySurfaces'

vi.mock('../components/ReplayBar', () => ({ ReplayBar: () => <div>Wiedergabe-Leiste</div> }))
vi.mock('../components/AudioPlayerSheet', () => ({ AudioPlayerSheet: () => <div>Durchhören</div> }))

const noop = () => {}

describe('lazySurfaces · warmView — a warmed view never flashes its fallback', () => {
  it('renders the Wiedergabe bar in the same commit once its chunk is warmed', async () => {
    await loadReplayBar()
    render(<Suspense fallback={<div>wartet</div>}>
      <ReplayBar incidentId="i1" startedAt="2026-12-04T10:00:00Z" onState={noop} onVehicles={noop} onExit={noop} />
    </Suspense>)
    expect(screen.getByText('Wiedergabe-Leiste')).toBeTruthy()
    expect(screen.queryByText('wartet')).toBeNull()
  })

  it('a view not warmed yet suspends, then shows', async () => {
    render(<Suspense fallback={<div>wartet</div>}>
      <AudioPlayerSheet row={{ id: 'r1', t: '10:00', icon: 'mic', text: 'Sprachnotiz', kind: 'audio' }} events={[]} readOnly onClose={noop} />
    </Suspense>)
    expect(screen.getByText('wartet')).toBeTruthy()
    expect(await screen.findByText('Durchhören')).toBeTruthy()
  })
})
