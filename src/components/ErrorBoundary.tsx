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

/**
 * Isolates unexpected runtime errors inside complex dashboard views (Leaflet map,
 * Recharts visualizations, or ONNX Runtime Web canvas rendering) so operators can
 * recover cleanly without losing the rest of the command center shell.
 */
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
    console.error(`UrbanFlow UI boundary caught error in ${this.props.sectionName ?? 'view'}:`, error, info.componentStack);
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
        <div className="rounded-lg bg-[#111827] border border-red-900/60 p-6 max-w-2xl space-y-4">
          <div className="flex items-center gap-2 text-red-400 text-sm font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Dashboard module encountered a runtime error
              {this.props.sectionName ? ` (${this.props.sectionName})` : ''}
            </span>
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Other UrbanFlow modules and the live simulation backend remain unaffected. You can retry
            rendering this panel or switch to another command module from the sidebar.
          </p>
          <div className="text-xs font-mono text-red-300/90 bg-[#0B1120] border border-slate-800 rounded px-3 py-2 break-words">
            {this.state.errorMessage}
          </div>
          <button
            type="button"
            onClick={this.handleReset}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Retry Module View</span>
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
