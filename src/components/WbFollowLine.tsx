// The followed Leitung on a Plan (lib/followLine), in the ink layer's board px and above every other
// stroke: a light edge, arrows in the direction it was DRAWN (never the water's flow), and one short
// pulse, storey after storey. Its twin on the Karte: FollowLineLayer.
import { appConfig } from '../config/appConfig'
import { LINE_DASH_SVG } from '../lib/draw'
import { lerpPoint, markerParamsAlong } from '../lib/lineStyle'
import { ARROW_BOX, arrowHeadPoints } from '../lib/mapImages'
import type { Pt } from '../lib/storeyClip'

/** the arrowhead centred on 0,0 and pointing along +x, at the Karte's 16px */
const HEAD = arrowHeadPoints(false).map(([x, y]) => `${(ARROW_BOX / 2 - y) / 3},${(x - ARROW_BOX / 2) / 3}`).join(' ')

/** Mount it with the line's id as `key`: the pulse runs once per mount (09-whiteboard.css). */
export function WbFollowLine({ runs, color, width, dashed, edge }: {
  /** the line per storey, with the clip of that storey's section */
  runs: { px: Pt[]; clip: string | undefined }[]
  color: string
  width: number
  dashed?: boolean
  /** the outer edge: dark, or the Atemschutz tone when its Trupp is due */
  edge: string
}) {
  const { pulse, pulseMs, arrowGapPx } = appConfig.drawing.follow
  return (
    <g className="wb-follow" fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ pointerEvents: 'none' }}>
      {runs.map(({ px, clip }, i) => {
        // a storey the line has just reached is one dot (WbInkLayer): lit, with no direction yet
        if (px.length === 1) {
          const [cx, cy] = px[0], r = width / 2 + 1.5
          return (
            <g key={i} clipPath={clip} stroke="none">
              <circle cx={cx} cy={cy} r={r + 4} fill={edge} /><circle cx={cx} cy={cy} r={r + 2.5} fill="#ffffff" /><circle cx={cx} cy={cy} r={r} fill={color} />
            </g>
          )
        }
        const points = px.map((p) => p.join(',')).join(' ')
        const along = markerParamsAlong(px, arrowGapPx)
        // a run shorter than half the gap still says its direction, once, in its middle
        const spots = along.length ? along : markerParamsAlong(px, px.reduce((n, p, k) => (k ? n + Math.hypot(p[0] - px[k - 1][0], p[1] - px[k - 1][1]) : 0), 0)).slice(0, 1)
        return (
          <g key={i} clipPath={clip}>
            <polyline points={points} stroke={edge} strokeWidth={width + 8} />
            <polyline points={points} stroke="#ffffff" strokeWidth={width + 5} />
            <polyline points={points} stroke={color} strokeWidth={width} strokeDasharray={dashed ? LINE_DASH_SVG : undefined} strokeLinecap={dashed ? 'butt' : undefined} />
            <polyline className="wb-follow-pulse" points={points} pathLength={1} stroke={pulse} strokeWidth={width} strokeLinecap="butt"
              style={{ animationDuration: `${pulseMs}ms`, animationDelay: `${i * pulseMs}ms` }} />
            {spots.map(({ seg, t, deg }, k) => {
              const [x, y] = lerpPoint(px[seg], px[seg + 1], t)
              return <polygon key={k} className="wb-follow-arrow" points={HEAD} transform={`translate(${x} ${y}) rotate(${deg})`}
                fill="#ffffff" stroke={appConfig.drawing.follow.edge} strokeWidth={5 / 3} />
            })}
          </g>
        )
      })}
    </g>
  )
}
