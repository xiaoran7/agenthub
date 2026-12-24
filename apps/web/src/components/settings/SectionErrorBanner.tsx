export interface SectionErrorBannerProps {
  message: string;
  onRetry?: (() => void) | undefined;
  retrying?: boolean | undefined;
  retryLabel?: string | undefined;
  retryingLabel?: string | undefined;
}

export function SectionErrorBanner({
  message,
  onRetry,
  retrying = false,
  retryLabel = "重试",
  retryingLabel = "重试中…",
}: SectionErrorBannerProps) {
  if (message.trim().length === 0) return null;
  return (
    <div className="section-error-banner" role="alert">
      <p className="section-error-banner-message">{message}</p>
      {onRetry !== undefined && (
        <button
          type="button"
          className="secondary section-error-banner-retry"
          disabled={retrying}
          onClick={onRetry}
        >
          {retrying ? retryingLabel : retryLabel}
        </button>
      )}
    </div>
  );
}
