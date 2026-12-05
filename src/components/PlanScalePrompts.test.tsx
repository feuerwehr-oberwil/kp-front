// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { PlanScalePrompt } from './PlanScalePrompts'
import { appConfig } from '../config/appConfig'

afterEach(cleanup)

const C = appConfig.copy.whiteboard.scale
const prompt = (photo?: boolean, why?: boolean) => (
  <PlanScalePrompt refMInput="" setRefMInput={() => {}} onCommit={() => {}} onClose={() => {}} photo={photo} why={why} />
)
const chips = () => [...document.querySelectorAll('.wb-cal-chip')].map((c) => c.textContent)

// sweep 03.12.2026, sign-off 8 block 13: an escape plan rarely carries a scale bar, so on a Tafel
// photo page the length's example is a door
describe('PlanScalePrompt · the example', () => {
  it('is the scale bar on a plan and a door on a photo page', () => {
    const { unmount } = render(prompt())
    expect(screen.getByText(C.promptBody)).toBeTruthy()
    unmount()
    render(prompt(true))
    expect(screen.getByText(C.promptBodyPhoto)).toBeTruthy()
    expect(screen.queryByText(C.promptBody)).toBeNull()
  })
})

// sweep 03.12.2026, sign-off 9 block 20: on a photo page the rest of the prompt speaks of the photo too
describe('PlanScalePrompt · on a photo page', () => {
  it('offers a 1 m chip ahead of the plan lengths', () => {
    const plan = appConfig.drawing.planScaleDefaultsM.map((m) => `${m} m`)
    const { unmount } = render(prompt())
    expect(chips()).toEqual(plan)
    unmount()
    render(prompt(true))
    expect(chips()).toEqual(['1 m', ...plan])
  })

  it('says the photo has no scale yet, not the plan', () => {
    const { unmount } = render(prompt(false, true))
    expect(screen.getByText(C.promptWhy)).toBeTruthy()
    unmount()
    render(prompt(true, true))
    expect(screen.getByText(C.promptWhyPhoto)).toBeTruthy()
    expect(screen.queryByText(C.promptWhy)).toBeNull()
  })
})
