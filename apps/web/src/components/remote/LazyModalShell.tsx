import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { useDialogFocus } from "../../lib/dialog-focus";

export type LazyComponentLoader<P> = () => Promise<{
  default: ComponentType<P>;
}>;

export interface LazyModalLoadingOverlayProps {
  title: string;
  loadingLabel?: string | undefined;
  onClose: () => void;
}

export function LazyModalLoadingOverlay({
  title,
  loadingLabel,
  onClose,
}: LazyModalLoadingOverlayProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const announcement = loadingLabel ?? `正在加载${title}…`;

  useDialogFocus(true, dialogRef, { onEscape: onClose });

  return (
    <div
      ref={dialogRef}
      className="lazy-modal-shell-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <header className="lazy-modal-shell-header">
        <h2 id={titleId} className="lazy-modal-shell-title">
          {title}
        </h2>
        <button
          type="button"
          className="lazy-modal-btn lazy-modal-btn-secondary"
          aria-label={`关闭${title}`}
          onClick={onClose}
        >
          关闭
        </button>
      </header>
      <div
        className="lazy-modal-shell-body"
        role="status"
        aria-live="polite"
        aria-busy="true"
      >
        <span className="sr-only">{announcement}</span>
        <div className="lazy-modal-skel-layout" aria-hidden="true">
          <div className="lazy-modal-skel-rail">
            <div className="remote-skel-bar is-selector" />
            <div className="remote-skel-row" />
            <div className="remote-skel-row is-short" />
            <div className="remote-skel-row" />
          </div>
          <div className="lazy-modal-skel-content">
            <div className="remote-skel-bar is-title" />
            <div className="lazy-modal-skel-card" />
            <div className="lazy-modal-skel-card is-compact" />
          </div>
        </div>
      </div>
    </div>
  );
}

export interface LazyModalErrorOverlayProps {
  title: string;
  onRetry: () => void;
  onClose: () => void;
  onReload: () => void;
}

export function LazyModalErrorOverlay({
  title,
  onRetry,
  onClose,
  onReload,
}: LazyModalErrorOverlayProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useDialogFocus(true, dialogRef, { onEscape: onClose });

  return (
    <div
      ref={dialogRef}
      className="lazy-modal-shell-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <header className="lazy-modal-shell-header">
        <h2 id={titleId} className="lazy-modal-shell-title">
          {title}
        </h2>
        <button
          type="button"
          className="lazy-modal-btn lazy-modal-btn-secondary"
          aria-label={`关闭${title}`}
          onClick={onClose}
        >
          关闭
        </button>
      </header>
      <div className="lazy-modal-shell-error-stage">
        <div className="lazy-modal-error-card" role="alert">
          <h3 className="lazy-modal-error-heading">{title}加载失败</h3>
          <p className="lazy-modal-error-desc">
            页面资源可能已更新或网络短暂波动，当前会话与未发送内容已保留。你可以重试加载、关闭返回会话，或刷新页面。
          </p>
          <div className="lazy-modal-error-actions">
            <button
              type="button"
              className="lazy-modal-btn lazy-modal-btn-primary"
              onClick={onRetry}
            >
              重试加载
            </button>
            <button
              type="button"
              className="lazy-modal-btn lazy-modal-btn-secondary"
              onClick={onClose}
            >
              关闭
            </button>
            <button
              type="button"
              className="lazy-modal-btn lazy-modal-btn-ghost"
              onClick={onReload}
            >
              刷新页面
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export interface LazyModalErrorBoundaryProps {
  title: string;
  children: ReactNode;
  resetKey?: string | number | undefined;
  onRetry: () => void;
  onClose: () => void;
  onReload?: (() => void) | undefined;
}

export interface LazyModalErrorBoundaryState {
  hasError: boolean;
}

export class LazyModalErrorBoundary extends Component<
  LazyModalErrorBoundaryProps,
  LazyModalErrorBoundaryState
> {
  override state: LazyModalErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): LazyModalErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("[AgentHub LazyModalShell]", error, info.componentStack);
  }

  override componentDidUpdate(prevProps: LazyModalErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  readonly handleRetry = (): void => {
    this.props.onRetry();
    this.setState({ hasError: false });
  };

  readonly handleClose = (): void => {
    this.setState({ hasError: false });
    this.props.onClose();
  };

  readonly handleReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    if (this.state.hasError) {
      return (
        <LazyModalErrorOverlay
          title={this.props.title}
          onRetry={this.handleRetry}
          onClose={this.handleClose}
          onReload={this.handleReload}
        />
      );
    }
    return this.props.children;
  }
}

export interface LazyModalShellProps<P extends object> {
  title: string;
  loader: LazyComponentLoader<P>;
  render: (Component: ComponentType<P>) => ReactNode;
  onClose: () => void;
  loadingLabel?: string | undefined;
  resetKey?: string | number | undefined;
  onReload?: (() => void) | undefined;
}

export function LazyModalShell<P extends object>({
  title,
  loader,
  render,
  onClose,
  loadingLabel,
  resetKey,
  onReload,
}: LazyModalShellProps<P>) {
  const [attempt, setAttempt] = useState(0);

  const LazyComponent = useMemo(() => lazy(loader), [loader, attempt]);

  const handleRetry = useCallback(() => {
    setAttempt((current) => current + 1);
  }, []);

  const boundaryResetKey = `${resetKey ?? ""}:${attempt}`;

  return (
    <LazyModalErrorBoundary
      title={title}
      resetKey={boundaryResetKey}
      onRetry={handleRetry}
      onClose={onClose}
      onReload={onReload}
    >
      <Suspense
        fallback={
          <LazyModalLoadingOverlay
            title={title}
            loadingLabel={loadingLabel}
            onClose={onClose}
          />
        }
      >
        {render(LazyComponent)}
      </Suspense>
    </LazyModalErrorBoundary>
  );
}
