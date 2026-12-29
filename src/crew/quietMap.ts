// The base map under the member's own area: a ground to read a shape and words on, not a map to
// search. Whatever tiles a station has, a veil in the page's own ground lies over them, so the area's
// line and the words stay the brightest things.
import type { StyleSpecification } from 'maplibre-gl'
import { pickerBaseStyle } from '../lib/pickerBaseStyle'
import { themeToken } from '../lib/themeToken'
import { defaultLayers } from '../lib/workspace'

/** `names`: keep the place names, faint under the veil – the editor needs a hint of where one is. */
export function quietStyle(night: boolean, names: boolean): StyleSpecification {
  const style = pickerBaseStyle(night, { vectorNames: true }) as StyleSpecification
  const bases = defaultLayers().filter((l) => l.base)
  const base = bases.find((l) => l.visible) ?? bases[0]
  // light pictures on a dark page: a base without night tiles is turned over
  const turned = night && !base?.nightTiles?.length
  return {
    ...style,
    layers: [
      ...style.layers.filter((l) => names || l.type !== 'symbol').map((l) => (l.type === 'raster'
        ? { ...l, paint: { ...l.paint, 'raster-saturation': -1, ...(turned && { 'raster-brightness-min': 1, 'raster-brightness-max': 0 }) } }
        : l)),
      { id: 'veil', type: 'background', paint: { 'background-color': themeToken('--map-bg', '#e9eef0'), 'background-opacity': night ? 0.72 : 0.7 } },
    ],
  }
}
