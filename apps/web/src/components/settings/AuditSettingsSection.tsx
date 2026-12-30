import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  accountErrorMessage,
  fetchAuditEvents,
  type AuditPage,
  type AuditScope,
} from "../../lib/account";
import { formatClock } from "../../lib/format";
import { useStatusAnnouncer } from "../StatusAnnouncer";
import {
  AUDIT_ACTION_LABELS,
  auditDetail,
  AuditIcon,
} from "../settings-constants";
import { SectionErrorBanner } from "./SectionErrorBanner";

export type AuditErrorKind = "initial" | "more";

export interface AuditLoadError {
  kind: AuditErrorKind;
  message: string;
}

export interface AuditFeedState {
  scope: AuditScope;
  page: AuditPage | undefined;
  error: AuditLoadError | undefined;
  loading: boolean;
}

export interface AuditFeedController {
  getSnapshot: () => AuditFeedState;
  subscribe: (listener: () => void) => () => void;
  setScope: (scope: AuditScope) => void;
  loadInitial: (clearError?: boolean) => Promise<void>;
  loadMore: (clearError?: boolean) => Promise<void>;
  retry: () => Promise<void>;
  invalidate: () => void;
}

export function createAuditFeedController(
  fetchEvents: typeof fetchAuditEvents = fetchAuditEvents,
): AuditFeedController {
  let state: AuditFeedState = {
    scope: "account",
    page: undefined,
    error: undefined,
    loading: true,
  };
  let seq = 0;
  const listeners = new Set<() => void>();

  const update = (next: AuditFeedState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  const loadInitial = async (clearError = true): Promise<void> => {
    const requestSeq = ++seq;
    const scope = state.scope;
    update({
      ...state,
      loading: true,
      error: clearError ? undefined : state.error,
    });
    try {
      const page = await fetchEvents(scope);
      if (seq !== requestSeq) return;
      update({ ...state, page, error: undefined, loading: false });
    } catch (cause) {
      if (seq !== requestSeq) return;
      update({
        ...state,
        error: { kind: "initial", message: accountErrorMessage(cause) },
        loading: false,
      });
    }
  };

  const loadMore = async (clearError = true): Promise<void> => {
    const before = state.page?.next_before;
    if (before === undefined || state.loading) return;
    const requestSeq = ++seq;
    const scope = state.scope;
    update({
      ...state,
      loading: true,
      error: clearError ? undefined : state.error,
    });
    try {
      const next = await fetchEvents(scope, before);
      if (seq !== requestSeq) return;
      update({
        ...state,
        page: {
          ...next,
          events: [...(state.page?.events ?? []), ...next.events],
        },
        error: undefined,
        loading: false,
      });
    } catch (cause) {
      if (seq !== requestSeq) return;
      update({
        ...state,
        error: { kind: "more", message: accountErrorMessage(cause) },
        loading: false,
      });
    }
  };

  const retry = (): Promise<void> => {
    if (state.loading) return Promise.resolve();
    if (state.error?.kind === "more") {
      return loadMore(false);
    }
    return loadInitial(false);
  };

  const setScope = (scope: AuditScope): void => {
    if (scope === state.scope) return;
    seq += 1;
    update({
      scope,
      page: undefined,
      error: undefined,
      loading: true,
    });
  };

  const invalidate = (): void => {
    seq += 1;
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setScope,
    loadInitial,
    loadMore,
    retry,
    invalidate,
  };
}

export function formatAuditScopeStatusAnnouncement(params: {
  loading: boolean;
  page: AuditPage | undefined;
  error: AuditLoadError | undefined;
}): string | null {
  if (params.error !== undefined) return null;
  if (params.page === undefined && params.loading) {
    return "正在读取审计记录…";
  }
  if (!params.loading && params.page !== undefined) {
    if (params.page.events.length === 0) {
      return "当前范围还没有审计记录。";
    }
    return `已加载 ${params.page.events.length} 条审计记录。`;
  }
  return null;
}

export interface AuditSettingsSectionProps {
  revision: number;
}

export function AuditSettingsSection({ revision }: AuditSettingsSectionProps) {
  const { announce } = useStatusAnnouncer();
  const [controller] = useState(() => createAuditFeedController());
  const pendingScopeAnnouncementRef = useRef<AuditScope | null>(null);
  const {
    scope: auditScope,
    page: auditPage,
    error: auditError,
    loading: auditLoading,
  } = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    void controller.loadInitial(true);
    return () => {
      controller.invalidate();
    };
  }, [revision, auditScope, controller]);

  useEffect(() => {
    if (pendingScopeAnnouncementRef.current !== auditScope) return;
    const message = formatAuditScopeStatusAnnouncement({
      loading: auditLoading,
      page: auditPage,
      error: auditError,
    });
    if (message) {
      announce(message);
    }
    if (!auditLoading) {
      pendingScopeAnnouncementRef.current = null;
    }
  }, [auditScope, auditLoading, auditPage, auditError, announce]);

  return (
    <section className="settings-section" aria-labelledby="audit-settings">
      <div className="settings-section-heading audit-section-heading">
        <span className="settings-section-icon" aria-hidden="true">
          <AuditIcon size={18} />
        </span>
        <div>
          <h3 id="audit-settings">审计记录</h3>
          <p>追踪账户安全与当前工作区的管理动作。</p>
        </div>
        <div className="audit-scope-switch" role="group" aria-label="审计范围">
          {(["account", "workspace"] as const).map((scope) => (
            <button
              aria-pressed={auditScope === scope}
              key={scope}
              onClick={() => {
                if (scope !== auditScope) {
                  pendingScopeAnnouncementRef.current = scope;
                  controller.setScope(scope);
                }
              }}
              type="button"
            >
              {scope === "account" ? "账户" : "当前工作区"}
            </button>
          ))}
        </div>
      </div>
      {auditPage === undefined && auditError !== undefined ? (
        <SectionErrorBanner
          message={auditError.message}
          onRetry={() => void controller.retry()}
          retrying={auditLoading}
        />
      ) : auditPage === undefined && auditLoading ? (
        <p className="settings-hint">正在读取审计记录…</p>
      ) : auditPage?.events.length === 0 ? (
        <p className="audit-empty">当前范围还没有审计记录。</p>
      ) : (
        <div className="audit-event-list">
          {auditPage?.events.map((event) => {
            const detail = auditDetail(event);
            return (
              <div className="audit-event-row" key={event.event_id}>
                <span
                  className="audit-event-marker"
                  data-scope={event.scope}
                  aria-hidden="true"
                />
                <span className="audit-event-copy">
                  <strong>{AUDIT_ACTION_LABELS[event.action]}</strong>
                  {detail.length > 0 && <small>{detail}</small>}
                </span>
                <time dateTime={event.created_at}>
                  {formatClock(event.created_at)}
                </time>
              </div>
            );
          })}
        </div>
      )}
      {auditPage?.next_before !== undefined && (
        <button
          className="secondary audit-load-more"
          disabled={auditLoading}
          onClick={() => void controller.loadMore(true)}
          type="button"
        >
          {auditLoading ? "读取中…" : "加载更多"}
        </button>
      )}
      {auditPage !== undefined && auditError !== undefined && (
        <SectionErrorBanner
          message={auditError.message}
          onRetry={() => void controller.retry()}
          retrying={auditLoading}
        />
      )}
    </section>
  );
}
