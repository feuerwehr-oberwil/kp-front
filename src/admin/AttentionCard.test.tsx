// @vitest-environment jsdom
import { render, screen, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AttentionCard, type AttentionItem } from './AttentionCard'

// «Braucht Aufmerksamkeit» (hunt 11.12.2026, kp-front-1): the server's list in the station's words.

const item = (over: Partial<AttentionItem>): AttentionItem =>
  ({ area: 'archive', count: 1, since: null, error: null, connector: null, detail: null, ...over })

afterEach(cleanup)

describe('AttentionCard', () => {
  it('names each concern, and prints the server\'s error line under it', () => {
    render(<AttentionCard items={[
      item({ area: 'archive', count: 2, since: '2026-12-03T08:00:00Z', error: '401 Unauthorized' }),
      item({ area: 'print', count: 1, error: 'Papierstau' }),
      item({ area: 'connector', connector: 'divera_alarms', since: '2026-12-02T01:10:00Z' }),
    ]} />)
    expect(screen.getByText(/^Einsatz-Ablage: 2 Einsätze nicht abgelegt \(seit 03\.12\.2026/)).toBeTruthy()
    expect(screen.getByText('401 Unauthorized')).toBeTruthy()
    expect(screen.getByText('Drucken: 1 Auftrag fehlgeschlagen')).toBeTruthy()
    expect(screen.getByText('Papierstau')).toBeTruthy()
    expect(screen.getByText(/^Divera-Alarmabruf: fehlgeschlagen seit 02\.12\.2026/)).toBeTruthy()
  })

  // Astra hunt kp-front-14 and 17: misses that later work no longer hides
  it('names a Rapport the Ablage did not keep and a webhook message that never arrived', () => {
    render(<AttentionCard items={[
      item({ area: 'report_keep', count: 2, since: '2026-12-03T08:00:00Z', error: 'Brand: OSError' }),
      item({ area: 'webhook_missed', connector: 'outbound_webhook', detail: 'hook.ch', since: '2026-12-02T01:10:00Z', error: 'HTTP 503' }),
    ]} />)
    expect(screen.getByText(/^Einsatz-Ablage: neuster Rapport von 2 Einsätzen nicht gespeichert \(seit 03\.12\.2026/)).toBeTruthy()
    expect(screen.getByText(/hook\.ch.*: eine Meldung nicht zugestellt \(02\.12\.2026/)).toBeTruthy()
    expect(screen.getByText('HTTP 503')).toBeTruthy()
  })

  it('says «Alles in Ordnung» on a good day – and never when the read failed', () => {
    render(<AttentionCard items={[]} />)
    expect(screen.getByText('Alles in Ordnung')).toBeTruthy()
    cleanup()
    render(<AttentionCard items={null} />)
    expect(screen.queryByText('Alles in Ordnung')).toBeNull()
  })
})
