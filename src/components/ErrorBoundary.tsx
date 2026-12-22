import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  sectionName?: string;
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(
      `UrbanFlow UI boundary caught error in ${this.props.sectionName ?? 'view'}:`,
      error,
      info.componentStack,
    );
  }

  public override componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.sectionName !== this.props.sectionName && this.state.hasError) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  private handleReset = () => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  public override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="rounded-lg bg-[var(--uf-card)] border border-[#EF4444]/50 p-6 max-w-2xl space-y-4">
          <div className="flex items-center gap-2 text-[var(--uf-error-fg)] text-sm font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Module encountered a runtime error
              {this.props.sectionName ? ` (${this.props.sectionName})` : ''}
            </span>
          </div>
          <p className="text-xs text-[var(--uf-text-secondary)] leading-relaxed">
            Other UrbanFlow modules and the live simulation backend remain unaffected. Retry rendering
            this view or select another workspace from the sidebar.
          </p>
          <div className="text-xs font-mono text-[var(--uf-error-fg)] bg-[var(--uf-bg)] border border-[var(--uf-border)] rounded-lg px-3 py-2 break-words">
            {this.state.errorMessage}
          </div>
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[var(--uf-primary)] hover:bg-[var(--uf-primary-hover)] text-[var(--uf-on-primary)] text-xs font-semibold transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Retry View</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
