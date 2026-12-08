import { expect, it } from 'vitest'
import { shortcutTarget } from './shortcuts'

it('maps only the three Android launcher URIs', () => {
  for (const target of ['karte', 'offline', 'einsatz']) {
    expect(shortcutTarget(`ch.kpfront.app://shortcut/${target}`)).toBe(target)
  }
  for (const url of ['https://shortcut/karte', 'ch.kpfront.app://other/karte', 'ch.kpfront.app://shortcut/unknown', '']) {
    expect(shortcutTarget(url)).toBeUndefined()
  }
})
