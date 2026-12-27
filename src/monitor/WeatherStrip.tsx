// The weather below the waiting screen (backend app/forecast): now, the next hours, the next days.
import { appConfig } from '../config/appConfig'
import { Icon } from '../lib/icons'
import { cx } from '../lib/cx'
import { fillTemplate, formatDate } from '../lib/format'
import type { MonitorWeather } from '../lib/monitor'
import { condition } from '../lib/weatherCondition'
import s from './WeatherStrip.module.css'

/** Gusts from here on are marked: a ladder and a tent notice them. */
const STRONG_KMH = 40

const degrees = (t: number) => `${Math.round(t) || 0}°`
const millimetres = (mm: number) => (mm >= 0.1 ? `${mm.toFixed(mm < 10 ? 1 : 0)} mm` : '–')
const weekday = (d: Date) => formatDate(d, { weekday: 'short' }).replace('.', '')

function Sky({ code, day }: { code: number; day: boolean }) {
  const { icon, label } = condition(code) ?? { icon: 'wx-cloud', label: '' }
  return <span className={s.sky} title={label}><Icon id={icon === 'sun' && !day ? 'moon' : icon} /></span>
}

/** Points to where the wind blows. */
const Arrow = ({ from }: { from: number }) => (
  <svg viewBox="0 0 24 24" className={s.arrow} style={{ transform: `rotate(${from + 180}deg)` }} aria-hidden="true"><path d="M12 2l7 19-7-5-7 5z" /></svg>
)

export function WeatherStrip({ weather: { now, hours, days } }: { weather: MonitorWeather }) {
  const C = appConfig.copy.monitor
  const strong = (gust: number) => gust >= STRONG_KMH && s.strong
  return (
    <section className={s.strip}>
      <div className={s.now}>
        <Sky code={now.code} day={now.is_day} />
        <p><b>{degrees(now.temp)}</b><span>{C.now}</span></p>
        <Arrow from={now.wind_dir} />
        <p><b>{Math.round(now.wind)}</b><span>{C.wind}</span><span className={cx(strong(now.gust))}>{fillTemplate(C.gusts, { n: Math.round(now.gust) })}</span></p>
      </div>
      <ul>
        {hours.map((h, i) => {
          const at = new Date(h.at)
          return (
            <li key={h.at} className={s.step}>
              <span className={s.when}>{(i === 0 || at.getHours() < 3) && `${weekday(at)} `}{String(at.getHours()).padStart(2, '0')}</span>
              <Sky code={h.code} day={h.is_day} />
              <b>{degrees(h.temp)}</b>
              <i className={cx(h.rain >= 0.1 && s.wet)}>{millimetres(h.rain)}</i>
              <i className={cx(strong(h.gust))}><Arrow from={h.wind_dir} />{Math.round(h.gust)}</i>
            </li>
          )
        })}
      </ul>
      <ul className={s.days}>
        {days.map((d) => (
          <li key={d.day} className={s.step}>
            <span className={s.when}>{weekday(new Date(`${d.day}T12:00:00`))}</span>
            <Sky code={d.code} day />
            <b>{degrees(d.high)}<small>{degrees(d.low)}</small></b>
            <i className={cx(d.rain >= 0.1 && s.wet)}>{millimetres(d.rain)}</i>
            <i className={cx(strong(d.gust))}>{fillTemplate(C.gusts, { n: Math.round(d.gust) })}</i>
          </li>
        ))}
      </ul>
      <p className={s.source}>{C.weatherSource}</p>
    </section>
  )
}
