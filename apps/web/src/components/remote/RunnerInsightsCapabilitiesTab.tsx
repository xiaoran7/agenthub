import { useMemo, useState } from "react";
import type { RemoteCapabilitiesSnapshot } from "@agent-pulse/contracts/insights";
import {
  formatSyncTimestamp,
  staleReasonLabel,
} from "@xiaoran7/agenthub-remote-core/cache";
import {
  formatCapabilitiesFilterAnnouncement,
  useDebouncedFilterAnnouncement,
} from "../../lib/useDebouncedFilterAnnouncement";
import { useRovingTablist } from "../../lib/useRovingTablist";

type CapFilter = "all" | "mcp" | "skills" | "hooks";
const CAP_FILTER_TABS: readonly CapFilter[] = ["all", "mcp", "skills", "hooks"];

export interface RunnerInsightsCapabilitiesTabProps {
  runnerLabel?: string | undefined;
  runnerOnline?: boolean | undefined;
  capabilities: RemoteCapabilitiesSnapshot | undefined;
  stale: boolean;
  staleReason?: string | undefined;
  cachedAt?: string | undefined;
  loading: boolean;
  error?: string | undefined;
  onRefresh: () => void;
}

export function RunnerInsightsCapabilitiesTab({
  runnerLabel,
  runnerOnline,
  capabilities,
  stale,
  staleReason,
  cachedAt,
  loading,
  error,
  onRefresh,
}: RunnerInsightsCapabilitiesTabProps) {
  const [filter, setFilter] = useState<CapFilter>("all");
  const { getTabProps } = useRovingTablist<CapFilter>({
    tabs: CAP_FILTER_TABS,
    activeTab: filter,
    onSelectTab: setFilter,
    hasPanel: false,
  });
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();

  const filteredMcp = useMemo(() => {
    const items = capabilities?.mcp_servers ?? [];
    if (!q) return items;
    return items.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.transport.toLowerCase().includes(q) ||
        (m.command?.toLowerCase().includes(q) ?? false) ||
        (m.url?.toLowerCase().includes(q) ?? false) ||
        m.agents.some((a) => a.toLowerCase().includes(q)),
    );
  }, [capabilities, q]);

  const filteredSkills = useMemo(() => {
    const items = capabilities?.skills ?? [];
    if (!q) return items;
    return items.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.agents.some((a) => a.toLowerCase().includes(q)),
    );
  }, [capabilities, q]);

  const filteredHooks = useMemo(() => {
    const items = capabilities?.hooks ?? [];
    if (!q) return items;
    return items.filter(
      (h) =>
        h.name.toLowerCase().includes(q) ||
        h.event_display.toLowerCase().includes(q) ||
        (h.matcher?.toLowerCase().includes(q) ?? false) ||
        h.agents.some((a) => a.toLowerCase().includes(q)),
    );
  }, [capabilities, q]);

  const showMcp = filter === "all" || filter === "mcp";
  const showSkills = filter === "all" || filter === "skills";
  const showHooks = filter === "all" || filter === "hooks";

  useDebouncedFilterAnnouncement(
    `${q}\0${filter}`,
    formatCapabilitiesFilterAnnouncement({
      filter,
      query: q,
      mcpCount: filteredMcp.length,
      skillsCount: filteredSkills.length,
      hooksCount: filteredHooks.length,
    }),
    { enabled: Boolean(capabilities) && !loading, deferWhileDisabled: true },
  );

  const runnerScopeText = runnerLabel
    ? `${runnerLabel}${runnerOnline === undefined ? "" : runnerOnline ? " · 在线" : " · 离线"}`
    : "未选择电脑";

  return (
    <div className="ri-stack">
      <div className="ri-toolbar">
        <div className="ri-segmented" role="tablist" aria-label="能力分类">
          {(
            [
              ["all", "全部"],
              ["mcp", `MCP (${capabilities?.total_mcp_servers ?? 0})`],
              ["skills", `技能 (${capabilities?.total_skills ?? 0})`],
              ["hooks", `钩子 (${capabilities?.total_hooks ?? 0})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              {...getTabProps(key)}
              className={`ri-seg-btn${filter === key ? " active" : ""}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <span
          className={`ri-pill ${runnerLabel && runnerOnline ? "ri-pill-accent" : "ri-pill-muted"}`}
          aria-label="当前电脑"
        >
          {runnerScopeText}
        </span>
        <div className="ri-toolbar-right">
          <input
            type="search"
            className="ri-search-input"
            placeholder="筛选 MCP / 技能 / 钩子…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="筛选能力项"
          />
          <button
            type="button"
            className="ri-action-btn"
            onClick={onRefresh}
            disabled={loading}
          >
            {loading ? "扫描中…" : "重新扫描"}
          </button>
        </div>
      </div>

      {stale && (
        <div className="ri-banner ri-banner-warn" role="status">
          <span>
            {staleReasonLabel(staleReason)} · 当前展示最近一次能力缓存
            {cachedAt ? `（同步于 ${formatSyncTimestamp(cachedAt)}）` : ""}
          </span>
        </div>
      )}

      {error && (
        <div className="ri-banner ri-banner-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      {loading && !capabilities ? (
        <div className="ri-cap-grid" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="ri-cap-card ri-skeleton" />
          ))}
        </div>
      ) : capabilities ? (
        <>
          {showMcp && (
            <section className="ri-card">
              <div className="ri-card-head">
                <h3>MCP 服务</h3>
                <span className="ri-muted">
                  {filteredMcp.length} 项 · 凭据与密钥值已脱敏
                </span>
              </div>
              {filteredMcp.length === 0 ? (
                <div className="ri-empty-inline">未发现匹配的 MCP 服务</div>
              ) : (
                <div className="ri-cap-grid">
                  {filteredMcp.map((mcp) => (
                    <article className="ri-cap-card" key={mcp.id}>
                      <div className="ri-cap-card-head">
                        <strong className="ri-cap-title">{mcp.name}</strong>
                        <div className="ri-pill-row">
                          <span className="ri-pill ri-pill-accent">
                            {mcp.transport.toUpperCase()}
                          </span>
                          <span
                            className={`ri-pill ${mcp.status === "error" ? "ri-pill-danger" : "ri-pill-muted"}`}
                          >
                            {mcp.status === "active"
                              ? "已激活"
                              : mcp.status === "error"
                                ? "异常"
                                : "已配置"}
                          </span>
                        </div>
                      </div>
                      {(mcp.url || mcp.command) && (
                        <div className="ri-cap-code ri-mono">
                          {mcp.url ||
                            [mcp.command, ...mcp.args]
                              .filter(Boolean)
                              .join(" ")}
                        </div>
                      )}
                      {(mcp.env_keys.length > 0 ||
                        mcp.header_keys.length > 0) && (
                        <div className="ri-cap-keys">
                          {mcp.env_keys.map((k) => (
                            <span
                              className="ri-key-chip ri-mono"
                              key={`e-${k}`}
                            >
                              ENV: {k}
                            </span>
                          ))}
                          {mcp.header_keys.map((k) => (
                            <span
                              className="ri-key-chip ri-mono"
                              key={`h-${k}`}
                            >
                              HDR: {k}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="ri-cap-foot">
                        <div className="ri-pill-row">
                          {mcp.agents.map((a) => (
                            <span className="ri-pill" key={a}>
                              {a}
                            </span>
                          ))}
                        </div>
                        <span className="ri-muted">{mcp.source}</span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          {showSkills && (
            <section className="ri-card">
              <div className="ri-card-head">
                <h3>技能库 (Skills)</h3>
                <span className="ri-muted">{filteredSkills.length} 项</span>
              </div>
              {filteredSkills.length === 0 ? (
                <div className="ri-empty-inline">未发现匹配的扩展技能</div>
              ) : (
                <div className="ri-cap-grid">
                  {filteredSkills.map((skill) => (
                    <article className="ri-cap-card" key={skill.id}>
                      <div className="ri-cap-card-head">
                        <strong className="ri-cap-title">{skill.name}</strong>
                        <div className="ri-pill-row">
                          {skill.has_scripts && (
                            <span className="ri-pill ri-pill-accent">
                              含脚本
                            </span>
                          )}
                          <span className="ri-pill ri-pill-muted">
                            {skill.enabled ? "已启用" : "已停用"}
                          </span>
                        </div>
                      </div>
                      {skill.description && (
                        <p className="ri-cap-desc">{skill.description}</p>
                      )}
                      <div className="ri-cap-foot">
                        <div className="ri-pill-row">
                          {skill.agents.map((a) => (
                            <span className="ri-pill" key={a}>
                              {a}
                            </span>
                          ))}
                        </div>
                        <span className="ri-muted">{skill.source}</span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          {showHooks && (
            <section className="ri-card">
              <div className="ri-card-head">
                <h3>生命周期钩子 (Hooks)</h3>
                <span className="ri-muted">{filteredHooks.length} 项</span>
              </div>
              {filteredHooks.length === 0 ? (
                <div className="ri-empty-inline">未发现匹配的生命周期钩子</div>
              ) : (
                <div className="ri-cap-grid">
                  {filteredHooks.map((hook) => (
                    <article className="ri-cap-card" key={hook.id}>
                      <div className="ri-cap-card-head">
                        <strong className="ri-cap-title">{hook.name}</strong>
                        <span className="ri-pill ri-pill-accent">
                          {hook.event_display || hook.event}
                        </span>
                      </div>
                      {hook.command_preview && (
                        <div className="ri-cap-code ri-mono">
                          {hook.command_preview}
                        </div>
                      )}
                      <div className="ri-cap-foot">
                        <div className="ri-pill-row">
                          {hook.matcher && (
                            <span className="ri-pill ri-mono">
                              matcher: {hook.matcher}
                            </span>
                          )}
                          {hook.agents.map((a) => (
                            <span className="ri-pill" key={a}>
                              {a}
                            </span>
                          ))}
                        </div>
                        <span className="ri-muted ri-num">
                          {hook.timeout_sec > 0
                            ? `${hook.timeout_sec}s`
                            : hook.source}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      ) : (
        <div className="ri-empty-box">
          暂无能力清单数据，请确认电脑端 Runner 已升级并在线。
        </div>
      )}
    </div>
  );
}
