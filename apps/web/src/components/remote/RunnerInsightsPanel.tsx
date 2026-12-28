import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  RemoteAgentStatusItem,
  RemoteCapabilitiesSnapshot,
  RemoteRunnerCapabilitiesResponse,
  RemoteRunnerUsageResponse,
  RemoteUsageSummaryResponse,
  UsagePeriod,
} from "@agent-pulse/contracts/insights";
import type { PanelConfig } from "../../lib/config";
import { useDialogFocus } from "../../lib/dialog-focus";
import type { GatewayIdentity } from "../../lib/api";
import type {
  RemoteRequest,
  RemoteRunner,
} from "@xiaoran7/agenthub-remote-core/fold";
import { remoteError } from "../../lib/remote-client";
import type { DeviceRecord } from "../../lib/types";
import { getDeviceLabel } from "../../lib/session-tree";
import { useRovingTablist } from "../../lib/useRovingTablist";
import {
  fetchRunnerCapabilities,
  fetchRunnerUsage,
  fetchUsageSummary,
  getCachedUsageSummary,
  isCachedUsageSummaryFresh,
} from "@xiaoran7/agenthub-remote-core/cache";
import { ArrowLeftIcon } from "../settings-constants";
import { PluginSettingsSection } from "../PluginSettingsSection";
import { RunnerInsightsUsageTab } from "./RunnerInsightsUsageTab";
import { RunnerInsightsCapabilitiesTab } from "./RunnerInsightsCapabilitiesTab";

type InsightsTab = "usage" | "plugins" | "capabilities";

const INSIGHTS_TAB_ORDER: readonly InsightsTab[] = [
  "usage",
  "capabilities",
  "plugins",
];

export function reconcileInsightsRunnerScope(
  selectedRunner: string,
  activeRunners: readonly Pick<RemoteRunner, "runner_id" | "online">[],
): string {
  if (selectedRunner === "all") return "all";
  if (activeRunners.some((r) => r.runner_id === selectedRunner)) {
    return selectedRunner;
  }
  return (
    activeRunners.find((r) => r.online)?.runner_id ??
    activeRunners[0]?.runner_id ??
    "all"
  );
}

export function buildRunnerInsightsDeviceRecords(
  activeRunners: readonly RemoteRunner[],
): DeviceRecord[] {
  return activeRunners.map((r) => ({
    device_id: r.runner_id,
    display_name: getDeviceLabel(r.runner_id, r.hello),
    created_at: "",
    last_seen_at: "",
    online: r.online,
    revoked: Boolean(r.revoked),
    ...(r.hello?.runner_version
      ? { runner_version: r.hello.runner_version }
      : {}),
  }));
}

export interface RunnerInsightsPanelProps {
  open: boolean;
  initialRunnerId?: string | undefined;
  initialTab?: InsightsTab | undefined;
  runners: RemoteRunner[];
  requestWithIdentity: RemoteRequest;
  panelConfig?: PanelConfig | undefined;
  identity: GatewayIdentity;
  onClose: () => void;
}

export function RunnerInsightsPanel({
  open,
  initialRunnerId,
  initialTab = "usage",
  runners,
  requestWithIdentity,
  panelConfig,
  identity,
  onClose,
}: RunnerInsightsPanelProps) {
  const activeRunners = useMemo(
    () => runners.filter((r) => !r.revoked),
    [runners],
  );
  const [tab, setTab] = useState<InsightsTab>(initialTab);
  const { getTabProps, getPanelProps } = useRovingTablist<InsightsTab>({
    tabs: INSIGHTS_TAB_ORDER,
    activeTab: tab,
    onSelectTab: setTab,
  });
  const [selectedRunner, setSelectedRunner] = useState<string>(
    initialRunnerId || "all",
  );
  const [period, setPeriod] = useState<UsagePeriod>("7d");

  const [summaryResp, setSummaryResp] = useState<
    RemoteUsageSummaryResponse | undefined
  >(() => getCachedUsageSummary("7d"));
  const [runnerUsageResp, setRunnerUsageResp] = useState<
    RemoteRunnerUsageResponse | undefined
  >(undefined);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageIndexing, setUsageIndexing] = useState(false);
  const [usageError, setUsageError] = useState<string | undefined>(undefined);
  const usageAbortRef = useRef<AbortController | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const capReqSeqRef = useRef(0);
  const prevOnlineIdsRef = useRef<Set<string> | null>(null);

  const [capResp, setCapResp] = useState<
    RemoteRunnerCapabilitiesResponse | undefined
  >(undefined);
  const [capLoading, setCapLoading] = useState(false);
  const [capError, setCapError] = useState<string | undefined>(undefined);

  const resolvedSelectedRunner = useMemo(
    () => reconcileInsightsRunnerScope(selectedRunner, activeRunners),
    [selectedRunner, activeRunners],
  );

  const effectiveSingleRunner = useMemo(() => {
    if (resolvedSelectedRunner !== "all") {
      return resolvedSelectedRunner;
    }
    return (
      activeRunners.find((r) => r.online)?.runner_id ??
      activeRunners[0]?.runner_id ??
      ""
    );
  }, [resolvedSelectedRunner, activeRunners]);
  const isSingleRunnerTab = tab === "capabilities" || tab === "plugins";

  const deviceRecords = useMemo<DeviceRecord[]>(
    () => buildRunnerInsightsDeviceRecords(activeRunners),
    [activeRunners],
  );

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setSelectedRunner(initialRunnerId || "all");
  }, [open, initialRunnerId, initialTab]);

  useEffect(() => {
    if (resolvedSelectedRunner !== selectedRunner) {
      setSelectedRunner(resolvedSelectedRunner);
    }
  }, [resolvedSelectedRunner, selectedRunner]);

  useDialogFocus(open, panelRef, { onEscape: onClose });

  const loadUsage = useCallback(
    async (force = false) => {
      usageAbortRef.current?.abort();
      const controller = new AbortController();
      usageAbortRef.current = controller;
      const { signal } = controller;
      const onIndexing = () => setUsageIndexing(true);
      setUsageLoading(true);
      setUsageIndexing(false);
      setUsageError(undefined);
      try {
        if (resolvedSelectedRunner === "all") {
          const data = await fetchUsageSummary(
            requestWithIdentity,
            period,
            force,
            signal,
            onIndexing,
          );
          if (signal.aborted) return;
          setSummaryResp(data);
        } else {
          const data = await fetchRunnerUsage(
            requestWithIdentity,
            resolvedSelectedRunner,
            period,
            force,
            signal,
            onIndexing,
          );
          if (signal.aborted) return;
          setRunnerUsageResp(data);
        }
      } catch (err) {
        if (signal.aborted) return;
        setUsageError(remoteError(err));
      } finally {
        if (usageAbortRef.current === controller) {
          setUsageLoading(false);
          setUsageIndexing(false);
          usageAbortRef.current = null;
        }
      }
    },
    [requestWithIdentity, resolvedSelectedRunner, period],
  );

  const loadCapabilities = useCallback(
    async (force = false) => {
      if (!effectiveSingleRunner) return;
      const seq = ++capReqSeqRef.current;
      setCapLoading(true);
      setCapError(undefined);
      try {
        const data = await fetchRunnerCapabilities(
          requestWithIdentity,
          effectiveSingleRunner,
          force,
        );
        if (seq !== capReqSeqRef.current) return;
        setCapResp(data);
      } catch (err) {
        if (seq !== capReqSeqRef.current) return;
        setCapError(remoteError(err));
      } finally {
        if (seq === capReqSeqRef.current) {
          setCapLoading(false);
        }
      }
    },
    [requestWithIdentity, effectiveSingleRunner],
  );

  useEffect(() => {
    if (!open || tab !== "usage") return;
    const cached = getCachedUsageSummary(period);
    if (cached) {
      setSummaryResp(cached);
    }
    if (resolvedSelectedRunner === "all" && isCachedUsageSummaryFresh(period)) {
      setUsageLoading(false);
      setUsageError(undefined);
      return;
    }
    void loadUsage(false);
    return () => usageAbortRef.current?.abort();
  }, [open, tab, period, resolvedSelectedRunner, loadUsage]);

  useEffect(() => {
    if (open && (tab === "capabilities" || tab === "plugins")) {
      void loadCapabilities(false);
    }
  }, [open, tab, loadCapabilities]);

  const onlineSignature = useMemo(
    () =>
      activeRunners
        .filter((r) => r.online)
        .map((r) => r.runner_id)
        .sort()
        .join(","),
    [activeRunners],
  );

  useEffect(() => {
    const current = new Set(onlineSignature ? onlineSignature.split(",") : []);
    const prev = prevOnlineIdsRef.current;
    prevOnlineIdsRef.current = current;
    if (!open || prev === null) return;
    const newlyOnline = [...current].filter((id) => !prev.has(id));
    if (newlyOnline.length === 0) return;
    if (tab === "usage") {
      if (
        resolvedSelectedRunner === "all" ||
        newlyOnline.includes(resolvedSelectedRunner)
      ) {
        void loadUsage(false);
      }
    } else if (
      (tab === "capabilities" || tab === "plugins") &&
      effectiveSingleRunner &&
      newlyOnline.includes(effectiveSingleRunner)
    ) {
      void loadCapabilities(false);
    }
  }, [
    open,
    tab,
    onlineSignature,
    resolvedSelectedRunner,
    effectiveSingleRunner,
    loadUsage,
    loadCapabilities,
  ]);

  if (!open) return null;

  const matchedSummary =
    summaryResp && summaryResp.period === period ? summaryResp : undefined;
  const matchedRunnerUsage =
    runnerUsageResp &&
    runnerUsageResp.runner === resolvedSelectedRunner &&
    runnerUsageResp.period === period
      ? runnerUsageResp
      : undefined;
  const hasAnySummaryUsage = Boolean(
    matchedSummary?.runners.some((r) => r.usage !== undefined),
  );
  const preloadedRunnerItem =
    resolvedSelectedRunner !== "all"
      ? matchedSummary?.runners.find((r) => r.runner === resolvedSelectedRunner)
      : undefined;
  const activeDigest =
    resolvedSelectedRunner === "all"
      ? hasAnySummaryUsage
        ? matchedSummary?.aggregate
        : undefined
      : (matchedRunnerUsage?.usage ?? preloadedRunnerItem?.usage);
  const usageStale =
    resolvedSelectedRunner === "all"
      ? Boolean(matchedSummary?.runners.some((r) => r.stale && r.usage))
      : Boolean(matchedRunnerUsage?.stale);
  const usageStaleReason =
    resolvedSelectedRunner === "all"
      ? matchedSummary?.runners.find((r) => r.stale && r.usage)?.stale_reason
      : matchedRunnerUsage?.stale_reason;
  const usageCachedAt =
    resolvedSelectedRunner === "all"
      ? matchedSummary?.runners.find((r) => r.cached_at)?.cached_at
      : matchedRunnerUsage?.cached_at;

  const selectedRunnerObj = activeRunners.find(
    (r) => r.runner_id === effectiveSingleRunner,
  );
  const selectedRunnerLabel = selectedRunnerObj
    ? getDeviceLabel(selectedRunnerObj.runner_id, selectedRunnerObj.hello)
    : undefined;
  const matchedCapResp =
    capResp && capResp.runner === effectiveSingleRunner ? capResp : undefined;
  const mergedAgents: RemoteAgentStatusItem[] =
    matchedCapResp && matchedCapResp.agents.length > 0
      ? matchedCapResp.agents
      : (selectedRunnerObj?.hello?.available_agents ?? []).map((a) => ({
          id: a.id,
          label: a.label,
          kind: a.kind === "plugin" ? "plugin" : "native",
          available: a.available,
          launchable: a.launchable,
          ...(a.reason !== undefined ? { reason: a.reason } : {}),
        }));
  const nativeAgents = mergedAgents.filter((a) => a.kind === "native");
  const effectiveCaps: RemoteCapabilitiesSnapshot | undefined =
    matchedCapResp?.capabilities;

  return (
    <div
      ref={panelRef}
      className="ri-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="电脑用量与能力洞察"
    >
      <header className="ri-header">
        <div className="ri-header-left">
          <button
            type="button"
            className="ri-back-btn"
            onClick={onClose}
            aria-label="返回会话"
          >
            <ArrowLeftIcon size={16} />
            <span>返回</span>
          </button>
          <div className="ri-title-wrap">
            <h2>电脑用量与能力</h2>
          </div>
        </div>
        <div className="ri-header-right">
          <label className="ri-runner-select-wrap">
            <span className="sr-only">选择电脑</span>
            <select
              className="ri-runner-select"
              value={
                isSingleRunnerTab
                  ? effectiveSingleRunner
                  : resolvedSelectedRunner
              }
              disabled={isSingleRunnerTab && activeRunners.length === 0}
              onChange={(e) => setSelectedRunner(e.target.value)}
            >
              {!isSingleRunnerTab && (
                <option value="all">
                  全部电脑汇总 ({activeRunners.length})
                </option>
              )}
              {isSingleRunnerTab && activeRunners.length === 0 && (
                <option value="">暂无可用电脑</option>
              )}
              {activeRunners.map((r) => (
                <option key={r.runner_id} value={r.runner_id}>
                  {getDeviceLabel(r.runner_id, r.hello)}
                  {r.online ? " · 在线" : " · 离线"}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      <nav className="ri-tabs-bar" aria-label="洞察功能导航">
        <div className="ri-tabs-inner" role="tablist" aria-label="洞察功能标签">
          {(
            [
              ["usage", "用量统计"],
              ["capabilities", "MCP / 技能 / 钩子"],
              ["plugins", "插件与智能体"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              {...getTabProps(key)}
              className={`ri-tab-btn${tab === key ? " active" : ""}`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </nav>

      <div className="ri-body">
        <div className="ri-container">
          {tab === "usage" && (
            <div {...getPanelProps("usage")}>
              <RunnerInsightsUsageTab
                period={period}
                onPeriodChange={setPeriod}
                digest={activeDigest}
                summaryRunners={matchedSummary?.runners}
                selectedRunnerId={resolvedSelectedRunner}
                onSelectRunner={(rid) => setSelectedRunner(rid)}
                stale={usageStale}
                staleReason={usageStaleReason}
                cachedAt={usageCachedAt}
                loading={usageLoading}
                indexing={usageIndexing}
                error={usageError}
                onRefresh={() => void loadUsage(true)}
              />
            </div>
          )}

          {tab === "capabilities" && (
            <div {...getPanelProps("capabilities")}>
              <RunnerInsightsCapabilitiesTab
                runnerLabel={selectedRunnerLabel}
                runnerOnline={selectedRunnerObj?.online}
                capabilities={effectiveCaps}
                stale={Boolean(matchedCapResp?.stale)}
                staleReason={matchedCapResp?.stale_reason}
                cachedAt={matchedCapResp?.cached_at}
                loading={capLoading}
                error={capError}
                onRefresh={() => void loadCapabilities(true)}
              />
            </div>
          )}

          {tab === "plugins" && (
            <div className="ri-stack" {...getPanelProps("plugins")}>
              <section className="ri-card">
                <div className="ri-card-head">
                  <h3>原生智能体运行时</h3>
                  <span className="ri-muted">
                    {selectedRunnerObj
                      ? getDeviceLabel(
                          selectedRunnerObj.runner_id,
                          selectedRunnerObj.hello,
                        )
                      : "未选择电脑"}
                  </span>
                </div>
                {nativeAgents.length === 0 ? (
                  <div className="ri-empty-inline">
                    暂无本机原生智能体探测记录
                  </div>
                ) : (
                  <div className="ri-agent-grid">
                    {nativeAgents.map((agent) => (
                      <div className="ri-agent-item" key={agent.id}>
                        <div>
                          <div className="ri-agent-name">{agent.label}</div>
                          <div className="ri-muted ri-mono">{agent.id}</div>
                        </div>
                        <span
                          className={`ri-pill ${agent.available ? "ri-pill-accent" : "ri-pill-muted"}`}
                        >
                          {agent.available ? "已就绪" : "未检测到"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {panelConfig && (
                <div className="ri-plugin-wrap">
                  <PluginSettingsSection
                    config={panelConfig}
                    identity={identity}
                    devices={deviceRecords}
                    controlledRunnerId={effectiveSingleRunner}
                    hideRunnerPicker
                    onEnsureDevices={() => {}}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
