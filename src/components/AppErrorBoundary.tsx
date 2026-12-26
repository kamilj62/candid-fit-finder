import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { failed: boolean };

export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Keep production diagnostics free of résumé, profile, and provider response content.
    console.error("Candidate Fit Finder caught an unexpected render error.");
  }

  render() {
    if (this.state.failed) {
      return (
        <main className="flex min-h-screen items-center justify-center bg-background px-5 py-10 text-foreground">
          <section role="alert" className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-sm sm:p-8">
            <p className="text-sm font-semibold text-primary">Candidate Fit Finder</p>
            <h1 className="mt-3 text-xl font-semibold tracking-tight">This page hit a problem</h1>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
              Reload the page to reconnect to your workspace. Your saved profile and résumé versions remain in your account.
            </p>
            <button
              type="button"
              className="mt-5 inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              onClick={() => window.location.reload()}
            >
              Reload workspace
            </button>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}
