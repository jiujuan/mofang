// Global render-error boundary: keeps a crashed view from blanking the shell and offers a controlled reset.
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Button } from '../ui/button.js'

interface AppErrorBoundaryState {
  failed: boolean
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = { failed: false }

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { failed: true }
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    // Keep the failure local to the boundary; no host paths or credentials are logged.
    console.error('render-error', error.message, info.componentStack ? 'component-stack' : '')
  }

  reset = () => { this.setState({ failed: false }) }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="grid h-dvh place-items-center px-6">
        <div role="alert" className="w-full max-w-sm space-y-3 text-sm">
          <h1 className="text-base font-semibold">页面渲染失败</h1>
          <p className="text-muted-foreground wrap-anywhere">界面遇到意外错误，可以重试恢复当前页面。</p>
          <Button type="button" onClick={this.reset}>重试</Button>
        </div>
      </div>
    )
  }
}
