import { describe, expect, it } from 'vitest'
import { ADMIN_ENTRIES, ADMIN_NAV, adminSectionFromPath, adminSectionHref, resolveAdminSection } from './adminNavigation'

describe('admin destinations and bookmarks', () => {
  it('has five areas and «Alle Einstellungen», and every page once', () => {
    expect(ADMIN_NAV.map((g) => g.id)).toEqual(['status', 'leute', 'verbindungen', 'objekte', 'station', 'einstellungen'])
    expect(new Set(ADMIN_ENTRIES).size).toBe(ADMIN_ENTRIES.length)
    for (const id of ADMIN_ENTRIES) {
      expect(adminSectionFromPath(adminSectionHref(id))).toBe(id)
      expect(adminSectionFromPath(`/admin/${id}`)).toBe(id)
    }
  })

  it.each([
    ['karte', 'identitaet'], ['journal', 'einstellungen'], ['rapport', 'einstellungen'], ['uebersicht', 'status'],
    ['statistik', 'verbindungen'], ['zugaenge', 'verbindungen'], ['divera', 'verbindungen'], ['links', 'verbindungen'],
  ])('keeps a device that remembers the old %s page working', (old, current) => {
    expect(resolveAdminSection(old)).toBe(current)
  })

  it.each([
    ['/admin/personal/mannschaft', 'mannschaft'], ['/admin/uebersicht/system', 'system'],
    ['/admin/anbindungen/zugaenge', 'verbindungen'], ['/admin/karte/ebenen', 'ebenen'],
  ])('keeps the old address %s working', (path, current) => {
    expect(adminSectionFromPath(path)).toBe(current)
  })

  it('opens an area on its first page', () => {
    for (const area of ADMIN_NAV) expect(adminSectionFromPath(`/admin/${area.id}`)).toBe(area.entries[0])
  })

  it('distinguishes a bare entry from an unknown path and rejects prototype keys', () => {
    expect(adminSectionFromPath('/admin')).toBeNull()
    expect(adminSectionFromPath('/admin/')).toBeNull()
    expect(adminSectionFromPath('/admin/leute/mannschaft/')).toBe('mannschaft')
    for (const path of ['/admin/unknown', '/admin/leute/mannschaft/extra', '/admin/toString']) {
      expect(adminSectionFromPath(path)).toBe('status')
    }
    expect(resolveAdminSection('constructor')).toBeNull()
  })
})
