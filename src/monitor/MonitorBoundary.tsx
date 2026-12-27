import { Component, type ErrorInfo, type ReactNode } from 'react'
import { reportClientError } from '../lib/reportError'

/** Catches a render error on the wall, where nobody can tap «Neu laden»: reports it, shows
 *  `fallback` and calls `onCrash`. Around the map without `onCrash`, so a map that cannot load
 *  never takes the alarm down with it. */
export class MonitorBoundary extends Component<
  { children: ReactNode; fallback: ReactNode; onCrash?: () => void }, { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportClientError(error, { kind: 'render', componentStack: info.componentStack ?? undefined })
    this.props.onCrash?.()
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
