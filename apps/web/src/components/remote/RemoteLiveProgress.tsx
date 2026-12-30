import { useEffect, useRef, useState } from "react";
import {
  looksLikeBackgroundTaskOutput,
  type ConversationGroup,
  type PlanStepEntry,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  collectCurrentTurnToolsFromGroups,
  extractLivePlanStepsFromGroups,
  extractRunningBackgroundTasksFromGroups,
  formatElapsedCompact,
  formatWebToolActionPhrase,
  isWebAwaitingPromptDelivery,
  parsePlanStepsFromTool,
  resolveWebLiveActivityLabel,
  resolveWebLiveStatusText,
  shouldShowLowerLiveShimmer,
} from "@xiaoran7/agenthub-remote-core/live-progress";

export {
  extractLivePlanStepsFromGroups,
  extractRunningBackgroundTasksFromGroups,
  formatElapsedCompact,
  formatWebToolActionPhrase,
  isWebAwaitingPromptDelivery,
  parsePlanStepsFromTool,
  resolveWebLiveActivityLabel,
  resolveWebLiveStatusText,
  shouldShowLowerLiveShimmer,
};

const PROVISIONAL_TURN_MARKER = ":u:";
const REAL_TURN_MARKER = ":t:";

export function buildActiveTurnKey(
  sessionKey: string,
  currentTurnId: string | null | undefined,
  latestUserTurnIndex: number | null | undefined,
): string {
  const normalizedTurnId = currentTurnId?.trim();
  if (normalizedTurnId) {
    return `${sessionKey}${REAL_TURN_MARKER}${normalizedTurnId}`;
  }
  return `${sessionKey}${PROVISIONAL_TURN_MARKER}${latestUserTurnIndex ?? -1}`;
}

export function isProvisionalTurnKeyPromotion(
  prevKey: string | undefined,
  nextKey: string | undefined,
): boolean {
  if (!prevKey || !nextKey) return false;
  const markerIndex = prevKey.lastIndexOf(PROVISIONAL_TURN_MARKER);
  if (markerIndex <= 0) return false;
  const provisionalSuffix = prevKey.slice(
    markerIndex + PROVISIONAL_TURN_MARKER.length,
  );
  if (!/^-?\d+$/.test(provisionalSuffix)) return false;
  const prevSessionKey = prevKey.slice(0, markerIndex);
  const expectedPrefix = `${prevSessionKey}${REAL_TURN_MARKER}`;
  if (!nextKey.startsWith(expectedPrefix)) return false;
  return nextKey.slice(expectedPrefix.length).trim().length > 0;
}

function PlanStepIcon({ status }: { status: PlanStepEntry["status"] }) {
  if (status === "completed") {
    return (
      <svg
        className="remote-plan-icon is-done"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="8"
          cy="8"
          r="6.25"
          stroke="currentColor"
          strokeWidth="1.3"
        />
        <path
          d="M5.2 8.2L7.1 10.1L10.9 6.2"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === "in_progress") {
    return (
      <span className="remote-plan-dots" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <svg
        className="remote-plan-icon is-failed"
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M5 5L11 11M11 5L5 11"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg
      className="remote-plan-icon is-pending"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export interface RemoteLiveProgressProps {
  itemGroups: ReadonlyArray<ConversationGroup>;
  eventPlanSteps: ReadonlyArray<PlanStepEntry>;
  isTurnExecuting: boolean;
  allowLiveRunning?: boolean | undefined;
  awaitingPromptDelivery?: boolean | undefined;
  hasPendingInterventions: boolean;
  isStreamingAssistant: boolean;
  retryingText: string | null;
  activeTurnKey?: string | undefined;
}

export function RemoteLiveProgress({
  itemGroups,
  eventPlanSteps,
  isTurnExecuting,
  allowLiveRunning = true,
  awaitingPromptDelivery = false,
  hasPendingInterventions,
  isStreamingAssistant,
  retryingText,
  activeTurnKey,
}: RemoteLiveProgressProps) {
  const [tasksOpen, setTasksOpen] = useState(false);
  const [liveToolsOpen, setLiveToolsOpen] = useState(false);
  const [liveStartMs, setLiveStartMs] = useState<number | null>(null);
  const [bgStartMs, setBgStartMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const effectiveTurnExecuting =
    allowLiveRunning && isTurnExecuting && !awaitingPromptDelivery;
  const turnScopeGroups = awaitingPromptDelivery ? [] : itemGroups;
  const planSteps = extractLivePlanStepsFromGroups(
    turnScopeGroups,
    eventPlanSteps,
    effectiveTurnExecuting,
    { allowLiveRunning },
  );
  const runningTasks = allowLiveRunning
    ? extractRunningBackgroundTasksFromGroups(itemGroups)
    : [];
  const currentTurnTools = collectCurrentTurnToolsFromGroups(turnScopeGroups);

  const hasBg = runningTasks.length > 0;
  const hasRunningFg = currentTurnTools.some(
    (t) =>
      t.status === "running" &&
      t.background !== true &&
      !(
        t.background !== false &&
        looksLikeBackgroundTaskOutput(t.output ?? t.text)
      ),
  );
  const statusLabel = resolveWebLiveActivityLabel(
    turnScopeGroups,
    retryingText,
  );
  const rawBgLabel =
    runningTasks.length === 1
      ? (formatWebToolActionPhrase(runningTasks[0]!) ?? "1 task running")
      : `${runningTasks.length} tasks running`;
  const showShimmer =
    effectiveTurnExecuting &&
    !hasPendingInterventions &&
    !isStreamingAssistant &&
    (!hasBg || Boolean(retryingText) || hasRunningFg);
  const showLowerShimmer = shouldShowLowerLiveShimmer(hasBg);
  const lowerLabelClass = `${showLowerShimmer ? "remote-text-shimmer" : "remote-live-status-plain"}${retryingText ? " is-warn" : ""}`;

  const prevTurnKeyRef = useRef<string | undefined>(activeTurnKey);
  useEffect(() => {
    const prevKey = prevTurnKeyRef.current;
    prevTurnKeyRef.current = activeTurnKey;
    // Ignore same-session provisional `:u:N` -> real `:t:turnId` promotion mid-turn so elapsed timer and expanded tools do not reset.
    if (isProvisionalTurnKeyPromotion(prevKey, activeTurnKey)) return;
    const t = Date.now();
    setLiveToolsOpen(false);
    setLiveStartMs(
      effectiveTurnExecuting && !hasPendingInterventions ? t : null,
    );
    setNowMs(t);
  }, [activeTurnKey]);

  const needsTick = showShimmer || hasBg;
  useEffect(() => {
    const t = Date.now();
    setLiveStartMs((prev) =>
      effectiveTurnExecuting && !hasPendingInterventions ? (prev ?? t) : null,
    );
    setBgStartMs((prev) => (hasBg ? (prev ?? t) : null));
    if (!needsTick) return;
    setNowMs(t);
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [effectiveTurnExecuting, hasPendingInterventions, hasBg, needsTick]);

  const liveElapsedSec =
    liveStartMs !== null ? Math.floor((nowMs - liveStartMs) / 1000) : 0;
  const bgElapsedSec =
    bgStartMs !== null ? Math.floor((nowMs - bgStartMs) / 1000) : 0;

  if (planSteps.length === 0 && runningTasks.length === 0 && !showShimmer) {
    return null;
  }

  const bgLabel = showShimmer ? `后台 · ${rawBgLabel}` : rawBgLabel;

  return (
    <div className="remote-live-progress">
      {planSteps.length > 0 && (
        <div
          className="remote-plan-checklist"
          role="list"
          aria-label="执行步骤"
        >
          {planSteps.map((s, idx) => (
            <div
              key={`${idx}-${s.step}`}
              className={`remote-plan-row is-${s.status}`}
              role="listitem"
            >
              <PlanStepIcon status={s.status} />
              <span className="remote-plan-title">{s.step}</span>
            </div>
          ))}
        </div>
      )}

      {runningTasks.length > 0 && (
        <div className="remote-bg-tasks-block">
          <button
            type="button"
            className="remote-bg-tasks-trigger"
            aria-expanded={tasksOpen}
            onClick={() => setTasksOpen((v) => !v)}
          >
            <span className="remote-text-shimmer">{bgLabel}</span>
            {bgElapsedSec >= 1 && (
              <span className="remote-live-elapsed">
                {formatElapsedCompact(bgElapsedSec)}
              </span>
            )}
            <span className="remote-bg-tasks-chevron" aria-hidden="true">
              {tasksOpen ? "▾" : "›"}
            </span>
          </button>
          {tasksOpen && (
            <div className="remote-bg-tasks-list">
              {runningTasks.map((task) => (
                <div key={task.id} className="remote-bg-task-item">
                  <span className="remote-bg-task-title">
                    {task.description || task.title || "后台命令"}
                  </span>
                  {task.command && (
                    <code className="remote-bg-task-cmd">{task.command}</code>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {showShimmer && (
        <div
          className="remote-turn-shimmer-row"
          role="status"
          aria-live="polite"
        >
          {currentTurnTools.length > 0 ? (
            <button
              type="button"
              className="remote-bg-tasks-trigger"
              aria-expanded={liveToolsOpen}
              onClick={() => setLiveToolsOpen((v) => !v)}
            >
              <span className={lowerLabelClass}>{statusLabel}</span>
              {liveElapsedSec >= 1 && (
                <span className="remote-live-elapsed">
                  {formatElapsedCompact(liveElapsedSec)}
                </span>
              )}
              <span className="remote-bg-tasks-chevron" aria-hidden="true">
                {liveToolsOpen ? "▾" : "›"}
              </span>
            </button>
          ) : (
            <div className="remote-live-action-inline">
              <span className={lowerLabelClass}>{statusLabel}</span>
              {liveElapsedSec >= 1 && (
                <span className="remote-live-elapsed">
                  {formatElapsedCompact(liveElapsedSec)}
                </span>
              )}
            </div>
          )}
          {liveToolsOpen && currentTurnTools.length > 0 && (
            <div className="remote-bg-tasks-list">
              {currentTurnTools.slice(-5).map((tool) => (
                <div key={tool.id} className="remote-bg-task-item">
                  <span className="remote-bg-task-title">
                    {formatWebToolActionPhrase(tool) ??
                      tool.title ??
                      "工具调用"}
                  </span>
                  {tool.command && (
                    <code className="remote-bg-task-cmd">{tool.command}</code>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
