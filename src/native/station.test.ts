import { describe, expect, it } from 'vitest'
import { einsatzPath, stationAddress } from './station'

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

describe('einsatzPath', () => {
  it('keeps the way to a scanned Einsatz', () => {
    for (const token of ['v0123456789abcdef', 'a0123456789abcdef', 's0123456789abcdef'])
      expect(einsatzPath(`https://front.feuerwehr.ch/l/${token}`)).toBe(`/l/${token}`)
  })
  it('knows no other page, least of all the one that makes a device the terminal', () => {
    for (const text of ['https://front.feuerwehr.ch/', 'https://front.feuerwehr.ch/e/0123456789', 'https://front.feuerwehr.ch/l/t0123456789abcdef', 'https://front.feuerwehr.ch/l/eyJhbGci.eyJ0eXBl.c2ln', 'front.feuerwehr.ch', 'https://a@front.feuerwehr.ch/l/v0123456789abcdef'])
      expect(einsatzPath(text), text).toBeNull()
  })
})
