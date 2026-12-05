// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { PlanScalePrompt } from './PlanScalePrompts'
import { appConfig } from '../config/appConfig'

afterEach(cleanup)

const C = appConfig.copy.whiteboard.scale
const prompt = (photo?: boolean) => (
  <PlanScalePrompt refMInput="" setRefMInput={() => {}} onCommit={() => {}} onClose={() => {}} photo={photo} />
)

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
