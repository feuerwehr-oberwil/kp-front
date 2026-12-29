// What ./lazy opens, each part in a chunk of its own, together with its text. Not in the start file.
const withCopy = async <T>(load: Promise<T>): Promise<T> => {
  const [part, { loadCrewCopy }] = await Promise.all([load, import('../config/copy/crew')])
  await loadCrewCopy()
  return part
}

export const alarmBar = () => withCopy(import('./AlarmBar'))
export const ringSheet = () => withCopy(import('./RingSheet'))
export const crewCount = () => withCopy(import('./CrewCount'))
export const crewApp = async () => {
  if (import.meta.env.DEV && location.search.includes('telefon')) (await import('./standIn')).installCrewPhone()
  return withCopy(import('./CrewApp'))
}
