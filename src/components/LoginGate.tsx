import { lazy, Suspense, type ReactNode } from 'react'
import { useAuth } from '../lib/auth'
import { DemoRibbon } from './DemoRibbon'
import { Splash } from './Splash'

const LoginScreen = lazy(() => import('./LoginScreen').then(({ LoginScreen }) => ({ default: LoginScreen })))

/** Keep the boot splash visible while the session and its first screen load. */
export function LoginGate({ children, onRosterAnswered }: { children: ReactNode; onRosterAnswered: () => void }) {
  const { user, loading } = useAuth()
  return (
    <>
      <DemoRibbon />
      <Suspense fallback={<Splash />}>
        {loading ? <Splash /> : user ? children : <LoginScreen onRosterAnswered={onRosterAnswered} />}
      </Suspense>
    </>
  )
}
