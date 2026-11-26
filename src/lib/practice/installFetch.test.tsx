// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { installPracticeFetch, usePracticeUser } from './installFetch'
import { answerPractice } from './localServer'

vi.mock('./localServer', () => ({ answerPractice: vi.fn(async () => Response.json([])) }))

const ID = '11111111-2222-4333-8444-555555555555'
// absolute: node's Request does not resolve the bare path a browser would
const EVENTS = `http://localhost/api/incidents/${ID}/events`

describe('usePracticeUser', () => {
  it('stamps the signed-in account on a practice request, and none after sign-out', async () => {
    localStorage.setItem('kp.practice.id', ID)
    installPracticeFetch()
    const { rerender } = renderHook(({ id }) => usePracticeUser(id), { initialProps: { id: 'u1' as string | null } })
    await fetch(EVENTS)
    rerender({ id: null })
    await fetch(EVENTS)
    expect(vi.mocked(answerPractice).mock.calls.map(([, ctx]) => ctx.userId)).toEqual(['u1', null])
  })
})
