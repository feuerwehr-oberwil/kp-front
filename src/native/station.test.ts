import { describe, expect, it } from 'vitest'
import { stationAddress } from './station'

describe('stationAddress', () => {
  it('takes a bare host, an address or any link of the station', () => {
    expect(stationAddress('front.feuerwehr.ch')).toBe('https://front.feuerwehr.ch')
    expect(stationAddress(' https://front.feuerwehr.ch/ ')).toBe('https://front.feuerwehr.ch')
    expect(stationAddress('https://front.feuerwehr.ch/?incident=abc#k=secret')).toBe('https://front.feuerwehr.ch')
    expect(stationAddress('front.feuerwehr.ch:8443/x')).toBe('https://front.feuerwehr.ch:8443')
  })
  it('refuses everything that is not a public https address', () => {
    for (const text of ['', '   ', 'feuerwehr', 'http://front.feuerwehr.ch', 'javascript:alert(1)', 'mailto:a@b.ch', 'http://localhost:8341'])
      expect(stationAddress(text), text).toBeNull()
  })
})
