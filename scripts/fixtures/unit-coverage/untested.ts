/** No test loads this file, so it has to count as a gap. */
export const never = (on: boolean) => {
  if (on) return 'on'
  return 'off'
}
