import { describe, expect, it, vi } from 'vitest'
import { dataOn } from './dataVersion'

let deployment: { dataVersion?: number | null } = {}
vi.mock('./deploymentConfig', () => ({ getDeploymentConfig: () => deployment }))

describe('dataOn', () => {
  it('says yes only when the server does', () => {
    expect(dataOn(5)).toBe(false) // no answer yet, or a server from before the switch
    deployment = { dataVersion: 4 }
    expect(dataOn(5)).toBe(false)
    deployment = { dataVersion: 5 }
    expect(dataOn(5)).toBe(true)
  })
})
