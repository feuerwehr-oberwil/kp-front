import { appConfig } from '../config/appConfig'

/** WMO present-weather code → a single condition icon + localized label. */
export function condition(code: number | null): { icon: string; label: string } | null {
  if (code == null) return null
  const c = appConfig.copy.weather.conditions
  if (code === 0) return { icon: 'sun', label: c.clear }
  if (code === 1) return { icon: 'wx-partly', label: c.fair }
  if (code === 2) return { icon: 'wx-partly', label: c.partly }
  if (code === 3) return { icon: 'wx-cloud', label: c.overcast }
  if (code === 45 || code === 48) return { icon: 'wx-fog', label: c.fog }
  if (code >= 51 && code <= 57) return { icon: 'wx-rain', label: c.drizzle }
  if (code >= 61 && code <= 67) return { icon: 'wx-rain', label: c.rain }
  if (code >= 71 && code <= 77) return { icon: 'wx-snow', label: c.snow }
  if (code >= 80 && code <= 82) return { icon: 'wx-rain', label: c.rainShowers }
  if (code === 85 || code === 86) return { icon: 'wx-snow', label: c.snowShowers }
  if (code >= 95) return { icon: 'wx-storm', label: c.thunder }
  return { icon: 'wx-cloud', label: c.cloudy }
}
