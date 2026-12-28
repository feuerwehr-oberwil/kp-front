// What counts as a colour in the Verwaltung (ui · ColorField, the Akzentfarbe, the map layers).

/** Hex, the four CSS forms, `#` optional — the SAME rule the API enforces
 *  (backend/app/schemas.py · _ACCENT_HEX) and the narrowest consumer needs (the PWA manifest's
 *  `theme_color` is hex-only; webmanifest.py · _HEX_COLOR). Keep the three in step. */
export const isHexColor = (raw: string) => /^#?(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(raw.trim())

/** …as `<input type="color">` needs it: exactly six digits, no alpha. A 3-digit hex is
 *  expanded and an 8-digit one loses its alpha — otherwise the picker silently shows BLACK for
 *  a colour that is perfectly valid everywhere else. */
export function pickerHex(raw: string): string {
  const v = raw.trim().replace(/^#/, '').toLowerCase()
  if (v.length === 3 || v.length === 4) return `#${v.slice(0, 3).split('').map((c) => c + c).join('')}`
  return `#${v.slice(0, 6)}`
}
