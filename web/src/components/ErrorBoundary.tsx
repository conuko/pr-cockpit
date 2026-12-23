import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorBanner } from './ui';

/** Keeps a page that fails to render from blanking the whole app. Moving to another `page` tries again. */
export class ErrorBoundary extends Component<{ page: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prev: { page: string }) {
    if (this.state.error && prev.page !== this.props.page) this.setState({ error: null });
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page failed to render:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="max-w-[720px] mx-auto px-4 sm:px-6 py-16 flex flex-col items-start gap-4">
        <h1 className="text-lg font-semibold">This page could not be shown</h1>
        <ErrorBanner error={this.state.error} className="w-full" />
        <button type="button" className="btn" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
