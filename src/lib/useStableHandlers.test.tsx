// @vitest-environment jsdom
// A memo child handed `useStableHandlers` renders for what it shows, never for a new closure –
// and a call still reaches the latest render's version.
import { act, cleanup, render } from '@testing-library/react'
import { memo, useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { useStableHandlers } from './useStableHandlers'

afterEach(cleanup)

it('keeps one identity across renders and calls the latest closure', () => {
  let renders = 0
  const Child = memo(function Child({ on }: { on: { pick: (n: number) => void } }) {
    renders++
    return <button type="button" onClick={() => on.pick(1)}>pick</button>
  })
  const seen: string[] = []
  let type: (s: string) => void = () => {}
  const Parent = () => {
    const [text, setText] = useState('')
    type = setText
    const on = useStableHandlers({ pick: (n: number) => { seen.push(`${text}:${n}`) } })
    return <Child on={on} />
  }
  const { getByText } = render(<Parent />)
  for (const s of ['L', 'La', 'Lag']) act(() => type(s))
  expect(renders).toBe(1)
  act(() => getByText('pick').click())
  expect(seen).toEqual(['Lag:1'])
})
