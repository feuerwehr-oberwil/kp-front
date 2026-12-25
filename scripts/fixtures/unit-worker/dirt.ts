// What scripts/unit-pool.test.mjs sends through one worker, twice: each file first looks for the
// dirt of the one before it, then leaves the same dirt behind. Not named *.test, so that the suite
// itself does not run it.
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { Capacitor } from '@capacitor/core'
import { fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { counter } from './state'

const NAME = 'kp-dirt'
type Dirty = Record<string, unknown>
const native = globalThis as unknown as Dirty

const databases = async () => (await indexedDB.databases()).map(({ name }) => name)
const isWindow = typeof window !== 'undefined'

export function leavesAndFindsNothing(file: string) {
  it(`${file} finds no dirt`, async ({ task }) => {
    Object.assign(task.meta, { pid: process.pid })
    // our own modules are evaluated again, and packages with state too
    expect(counter.files).toBe(0)
    expect(await databases()).toEqual([])
    expect(Capacitor.isNativePlatform()).toBe(false)
    // globals: a new one, a replaced one, one property below them, and the environment
    expect(native[NAME]).toBeUndefined()
    expect(structuredClone([1])).toEqual([1])
    expect((AbortSignal as unknown as Dirty)[NAME]).toBeUndefined()
    expect(NAME in Response.prototype).toBe(false)
    expect(NAME in navigator).toBe(false)
    expect(process.env[NAME]).toBeUndefined()
    expect(vi.isFakeTimers()).toBe(false)
    // Vitest reports an error nobody caught only while its own listener is alone
    for (const event of ['uncaughtException', 'unhandledRejection']) expect(process.listenerCount(event)).toBe(1)
    // and a failure still names the line it happened on
    const { stack } = new Error()
    const line = readFileSync(new URL(import.meta.url), 'utf8').split('\n').findIndex((text) => text.includes('new Error()')) + 1
    expect(stack).toContain(`dirt.ts:${line}:`)
    if (isWindow) {
      expect(document.body.childElementCount).toBe(0)
      expect(localStorage.length).toBe(0)
      expect(location.pathname).toBe('/')
      expect(NAME in Element.prototype).toBe(false)
      expect(window.dispatchEvent(new Event(NAME, { cancelable: true }))).toBe(true)
    }
    // an interval of the file before would have ticked by now
    await new Promise((done) => { setTimeout(done, 30) })
    expect(native[`${NAME}-ticks`]).toBeUndefined()
  })

  it(`${file} gets what a package adds to the globals while it loads`, async () => {
    // pdf.js' legacy build brings core-js; Node has a `toHex` of its own from 25 on, so that one is taken out first
    Reflect.deleteProperty(Uint8Array.prototype, 'toHex')
    await import('pdfjs-dist/legacy/build/pdf.mjs')
    expect('toHex' in Uint8Array.prototype).toBe(true)
  }, 30_000)

  if (isWindow) {
    it(`${file} sees its own document through screen, and React takes no owner stacks`, () => {
      const [one, two] = [createElement('p', null, file), createElement('p')] as unknown as { _debugStack: Error }[]
      render(one as never)
      expect(screen.getByText(file)).toBe(document.querySelector('p'))
      expect(one._debugStack).toBe(two._debugStack)
    })

    it(`${file} gets React's onSelect, although the file before never released the mouse`, () => {
      const onSelect = vi.fn()
      render(createElement('input', { defaultValue: file, onSelect }))
      const field = screen.getByRole<HTMLInputElement>('textbox')
      field.focus()
      field.setSelectionRange(1, 2)
      fireEvent.select(field)
      expect(onSelect).toHaveBeenCalled()
      fireEvent.mouseDown(field)
    })
  }

  it(`${file} leaves dirt`, async () => {
    counter.files++
    Capacitor.isNativePlatform = () => true
    await new Promise((done) => { indexedDB.open(NAME).onsuccess = done })
    native[NAME] = true
    native.structuredClone = () => NAME
    for (const target of [AbortSignal, Response.prototype, navigator]) Object.defineProperty(target, NAME, { configurable: true, value: true })
    process.env[NAME] = 'x'
    process.on('uncaughtException', () => {})
    process.once('unhandledRejection', () => {})
    setInterval(() => { native[`${NAME}-ticks`] = true }, 5)
    if (isWindow) {
      localStorage.setItem(NAME, 'x')
      history.pushState(null, '', `/${NAME}`)
      Object.defineProperty(Element.prototype, NAME, { configurable: true, value: true })
      window.addEventListener(NAME, (e) => { e.preventDefault() })
      document.body.append(document.createElement('div'))
    }
    vi.stubGlobal('fetch', NAME)
    vi.useFakeTimers()
  })
}
