import { preprocessCSS, resolveConfig } from 'vite'
import { expect, it } from 'vitest'
import { containerFallback, containerWithoutFallback } from './container-fallback.mjs'

const build = async (css) => (await preprocessCSS(css, 'x.css', await resolveConfig(
  { configFile: false, css: { postcss: { plugins: [containerFallback()] } } }, 'build'))).code

it('writes a page’s container query once more as the media query of a browser without them', async () => {
  const css = await build('@media (hover: hover) { @container page (max-width: 1079px) { .a { color: red } } } @container wall (min-width: 9px) { .b { color: red } }')
  expect(css.replace(/\s+/g, '')).toBe('@media(hover:hover){@containerpage(max-width:1079px){.a{color:red}}'
    + '@supportsnot(container-type:inline-size){@media(max-width:1079px){.a{color:red}}}}@containerwall(min-width:9px){.b{color:red}}')
  expect(containerWithoutFallback(css)).toBeNull()
})

it('leaves a block that carries its fallback, and names one that has none', async () => {
  const own = '@container page (min-width: 9px) { .a { color: red } } @supports not (container-type: inline-size) { @media (min-width: 9px) { .a { color: red } } }'
  expect((await build(own)).match(/@supports/g)).toHaveLength(1)
  expect(containerWithoutFallback('@container page (min-width:9px){.a{color:red}}.b{color:red}')).toBe('@container page (min-width:9px){')
})
