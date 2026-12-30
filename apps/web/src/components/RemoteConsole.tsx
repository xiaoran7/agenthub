import { preloadUsageSummary } from "@xiaoran7/agenthub-remote-core/cache";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RemoteCommand } from "@agent-pulse/contracts/remote";
import type { AccountView } from "../lib/account";
import type { PanelConfig } from "../lib/config";
import {
  cleanBannerText,
  groupConversationItems,
  latestPlanStepsForScope,
  type MessageImage,
  type RemoteAttachment,
  type RemotePermissionMode,
  type RemoteRequest,
} from "@xiaoran7/agenthub-remote-core/fold";
import { remoteRequest } from "../lib/remote-client";
import {
  completeDetachSession,
  computeEffectiveConversationItems,
  deriveConsoleSessionFlags,
  findLatestCommandFailure,
} from "../lib/remote-command-helpers";
import { submitDeclineWithFeedbackFlow } from "../lib/decline-feedback";
import { shouldShowContinueChip } from "../lib/remote-ux-helpers";
import { getProviderInfo } from "../lib/session-tree";
import { useMobileConsoleLayout } from "./useMobileConsoleLayout";
import { SkipLink } from "./SkipLink";
import {
  buildSessionModelOptions,
  sessionKey,
} from "./remote/remote-model-options";
import { RemoteComposer } from "./remote/RemoteComposer";
import { RemoteConsoleModals } from "./remote/RemoteConsoleModals";
import { useFindInSessionBar } from "./remote/RemoteFindInChatBar";
import { RemoteHeader } from "./remote/RemoteHeader";
import { useSubagentNav } from "./remote/RemoteSubagentSwitcher";
import { RemoteInterventionDock } from "./remote/RemoteInterventionDock";
import { RemoteSidebar } from "./remote/RemoteSidebar";
import { RemoteTimeline } from "./remote/RemoteTimeline";
import { RemoteWelcome } from "./remote/RemoteWelcome";
import { useRemoteCommandDispatch } from "./remote/useRemoteCommandDispatch";
import { useRemoteComposer } from "./remote/useRemoteComposer";
import { useRemoteLaunch } from "./remote/useRemoteLaunch";
import { useRemoteSessionItems } from "./remote/useRemoteSessionItems";
import { useRemoteSidebarState } from "./remote/useRemoteSidebarState";
import { useRemoteSync } from "./remote/useRemoteSync";
import { useSettingsModal } from "./remote/useSettingsModal";
import type { TimelineAnchorSnapshot } from "../lib/timeline-anchor";
import "./remote.css";

export function RemoteConsole({
  request = remoteRequest,
  onAuthenticationRequired,
  account,
  onAccountUpdated,
  onLogout,
  onLoggedOut,
  config,
}: {
  request?: RemoteRequest;
  onAuthenticationRequired?: () => void;
  account?: AccountView | null;
  onAccountUpdated?: (next: AccountView) => void;
  onLogout?: () => void;
  onLoggedOut?: () => void;
  config?: PanelConfig | undefined;
}) {
  const [selected, setSelected] = useState("");
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const navigationEpochRef = useRef(0);
  const selectUserSession = (next: string) => {
    navigationEpochRef.current += 1;
    selectedRef.current = next;
    setSelected(next);
  };
  const [runner, setRunner] = useState("");
  const [folderBrowserOpen, setFolderBrowserOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const settings = useSettingsModal(config);
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [insightsRunnerId, setInsightsRunnerId] = useState<string>();
  const [permissionMode, setPermissionMode] =
    useState<RemotePermissionMode>("default");
  const [permissionModeTouched, setPermissionModeTouched] = useState(false);
  const [promptAnchorEpoch, setPromptAnchorEpoch] = useState(0);
  const [dismissedFailure, setDismissedFailure] = useState<string | null>(null);
  const findBar = useFindInSessionBar(selected);

  const attempts = useRef(new Map<string, RemoteCommand>());
  const pendingLaunchPermissionRef = useRef<{
    sessionKey: string;
    mode: RemotePermissionMode;
  } | null>(null);
  const seedSessionDraftRef = useRef<
    (sKey: string, text: string, attachments?: RemoteAttachment[]) => void
  >(() => {});
  const seedOptimisticPromptRef = useRef<
    (s: string, id: string, text: string, images?: MessageImage[]) => void
  >(() => {});
  const timelineRef = useRef<HTMLDivElement>(null);
  const timelineAnchorsRef = useRef(new Map<string, TimelineAnchorSnapshot>());

  useEffect(() => setDismissedFailure(null), [selected]);

  const requestWithIdentity = useMemo<RemoteRequest>(
    () =>
      (
        path,
        body,
        timeoutMs = 25000,
        _userId?: string,
        signal?: AbortSignal,
        priority?: "high" | "low" | "auto",
      ) =>
        request(
          path,
          body,
          timeoutMs,
          account?.user.user_id ?? settings.panelConfig?.userId,
          signal,
          priority,
        ),
    [request, account?.user.user_id, settings.panelConfig?.userId],
  );

  const mobile = useMobileConsoleLayout();
  const sync = useRemoteSync({
    requestWithIdentity,
    selected,
    setSelected,
    onAuthenticationRequired,
    panelConfig: settings.panelConfig,
    account,
    settingsOpen: settings.settingsOpen,
    launchRunner: runner,
  });

  const hasActiveRunner = sync.runners.some((r) => !r.revoked);
  useEffect(() => {
    if (!hasActiveRunner) return;
    preloadUsageSummary(requestWithIdentity);
  }, [hasActiveRunner, requestWithIdentity]);

  const sidebar = useRemoteSidebarState({
    snapshot: sync.snapshot,
    runners: sync.runners,
    helloEntries: sync.helloEntries,
    discovered: sync.discovered,
    allKnownPlugins: sync.allKnownPlugins,
    selected,
    isMobile: mobile.isMobile,
    mobileDrawerOpen: mobile.mobileDrawerOpen,
    openMobileDrawer: mobile.openMobileDrawer,
    closeMobileDrawer: mobile.closeMobileDrawer,
    settingsOpen: settings.settingsOpen,
    setSettingsOpen: settings.setSettingsOpen,
    hasBlockingModalOpen: paletteOpen || insightsOpen || folderBrowserOpen,
    onOpenCommandPalette: () => setPaletteOpen((prev) => !prev),
    onOpenFindInSession: findBar.openFind,
  });

  const launchState = useRemoteLaunch({
    snapshot: sync.snapshot,
    runners: sync.runners,
    plugins: sync.plugins,
    runner,
    setRunner,
    selected,
    onSelectSession: selectUserSession,
    activeRunnerId: sidebar.activeRunnerId,
    providerFilter: sidebar.providerFilter,
    isMobile: mobile.isMobile,
    attempts,
    requestWithIdentity,
    refresh: sync.refresh,
    refreshSessionDetail: sync.refreshSessionDetail,
    setError: sync.setError,
    selectedRef,
    navigationEpochRef,
    setSelectedRunnerId: sidebar.setSelectedRunnerId,
    setProviderFilter: sidebar.setProviderFilter,
    userSelectedProviderRef: sidebar.userSelectedProviderRef,
    setPermissionMode,
    setPermissionModeTouched,
    pendingLaunchPermissionRef,
    setMobileDrawerOpen: mobile.setMobileDrawerOpen,
    onSeedSessionDraft: (sKey, text, atts) =>
      seedSessionDraftRef.current(sKey, text, atts),
    onSeedOptimisticPrompt: (sKey, clientCmdId, text, images) =>
      seedOptimisticPromptRef.current(sKey, clientCmdId, text, images),
  });

  const {
    session,
    connected,
    supportsCodexControl,
    supportsUniversalPreview,
    codexSession,
    canReleaseSession,
    canDetachSession,
    releasingControl,
    isReadOnlyExternal,
    canTakeControl,
    hasInFlightPrompt,
    baseTurnExecuting,
    selectedLaunchRunner,
    canBrowseRemoteFs,
  } = deriveConsoleSessionFlags(
    selected,
    sync.snapshot.sessions,
    sync.runners,
    sync.commands,
    runner,
  );

  const { items, settledItems, approvals, questions, turnFailure } =
    useRemoteSessionItems(sync.events, sync.commands, selected, session);

  const composerCallbacksRef = useRef({
    setTakeoverDrafts: (() => {}) as never,
    forgetTakeoverDraft: (_sKey: string) => {},
    updateOptimisticForSession: (() => {}) as never,
    restoreRollbackDraft: (() => {}) as never,
  });

  const dispatch = useRemoteCommandDispatch({
    selected,
    session,
    runners: sync.runners,
    commands: sync.commands,
    codexSession,
    sessionLoading: sync.sessionLoading,
    itemsCount: items.length,
    launchBusy: launchState.launchBusy,
    attempts,
    requestWithIdentity,
    refresh: sync.refresh,
    refreshSessionDetail: sync.refreshSessionDetail,
    setError: sync.setError,
    setDismissedFailure,
    supportsCodexControl,
    supportsUniversalPreview,
    composerCallbacksRef: composerCallbacksRef as never,
  });

  const composer = useRemoteComposer({
    selected,
    session,
    runners: sync.runners,
    commands: sync.commands,
    items,
    settledItems,
    sessionSeeded: sync.sessionSeeded,
    connected,
    canTakeControl,
    busy: dispatch.busy,
    baseTurnExecuting,
    turnFailure,
    permissionMode,
    setPermissionMode,
    permissionModeTouched,
    setPermissionModeTouched,
    pendingLaunchPermissionRef,
    submitRef: dispatch.submitRef,
    setError: sync.setError,
    onPromptSubmitted: () => setPromptAnchorEpoch((n) => n + 1),
    setDismissedFailure,
  });
  seedSessionDraftRef.current = composer.seedSessionDraft;
  seedOptimisticPromptRef.current = (sKey, clientCmdId, text, images) => {
    composer.updateOptimisticForSession(sKey, (cur) => [
      ...cur.filter((p) => p.id !== clientCmdId),
      {
        id: clientCmdId,
        text,
        ...(images && images.length > 0 ? { images } : {}),
        createdAt: Date.now(),
        neededUserRows: 1,
        createdUnseeded: false,
      },
    ]);
  };
  composerCallbacksRef.current = {
    setTakeoverDrafts: composer.setTakeoverDrafts as never,
    forgetTakeoverDraft: composer.forgetTakeoverDraft,
    updateOptimisticForSession: composer.updateOptimisticForSession as never,
    restoreRollbackDraft: composer.restoreRollbackDraft as never,
  };

  const effectiveItems = useMemo(
    () =>
      computeEffectiveConversationItems(
        items,
        settledItems,
        sync.commands,
        composer.optimisticPrompts,
        sync.sessionSeeded,
        undefined,
        !baseTurnExecuting,
      ),
    [
      items,
      settledItems,
      sync.commands,
      composer.optimisticPrompts,
      sync.sessionSeeded,
      baseTurnExecuting,
    ],
  );
  const itemGroups = useMemo(
    () => groupConversationItems(effectiveItems),
    [effectiveItems],
  );
  const sessionModelOptions = useMemo(
    () =>
      buildSessionModelOptions(
        session,
        sync.runners,
        sync.discovered,
        sync.allKnownPlugins,
      ),
    [session, sync.runners, sync.discovered, sync.allKnownPlugins],
  );
  const sessionProviderName = session
    ? getProviderInfo(
        session.binding.provider_session_id,
        sync.discovered.get(
          `${session.runner_id}/${session.binding.provider_session_id}`,
        )?.provider ?? session.provider,
        sync.allKnownPlugins,
      ).name
    : getProviderInfo("", undefined, sync.allKnownPlugins).name;

  const lastUserIndex = effectiveItems.findLastIndex(
    (item) => item.kind === "user",
  );
  const isWaitingFirstAssistant = Boolean(
    (composer.optimisticPrompts.length > 0 || composer.isTurnExecuting) &&
    lastUserIndex >= 0 &&
    !effectiveItems
      .slice(lastUserIndex + 1)
      .some((item) => item.kind === "assistant") &&
    approvals.length === 0 &&
    questions.length === 0,
  );

  const latestFailure = findLatestCommandFailure(sync.commands);
  const showContinueChip = shouldShowContinueChip({
    connected,
    canTakeControl,
    isTurnExecuting: composer.isTurnExecuting,
    executionState: session?.binding.execution_state,
    hasTerminalFailure: Boolean(
      (turnFailure && !turnFailure.retrying) || latestFailure,
    ),
    recentlyInterrupted: composer.recentlyInterrupted,
    draftEmpty: !composer.text.trim() && composer.attachments.length === 0,
    hasQueuedPrompt: Boolean(composer.activeQueuedPrompt),
  });

  const handleDetachSession = () => {
    void completeDetachSession({
      targetKey: selected,
      navigationEpochAtStart: navigationEpochRef.current,
      submitDetach: () => dispatch.submit({ action: "detach_session" }),
      getCurrentSelected: () => selectedRef.current,
      getCurrentNavigationEpoch: () => navigationEpochRef.current,
      clearSelection: () => selectUserSession(""),
      refresh: () => sync.refresh.current?.(),
    });
  };

  const closeMobileDrawer = () => {
    if (mobile.isMobile) mobile.setMobileDrawerOpen(false);
  };

  const jumpToSession = (sKey: string, rId?: string) => {
    if (rId) sidebar.setSelectedRunnerId(rId);
    if (sKey !== selected) {
      selectUserSession(sKey);
      sync.setError("");
    }
    closeMobileDrawer();
  };

  const resumeCandidateAndClose = (
    rId: string,
    wsId: string,
    providerSid: string,
  ) => {
    sidebar.setSelectedRunnerId(rId);
    closeMobileDrawer();
    void launchState.resumeCandidate(rId, wsId, providerSid);
  };

  const resolveAttentionApproval = (
    entry: { sessionKey: string },
    approval: { approval_id: string },
    approved: boolean,
  ) => {
    const target = sync.snapshot.sessions.find(
      (item) => sessionKey(item) === entry.sessionKey,
    );
    if (!target) {
      sync.setError("该会话已不在当前快照中，请刷新后重试");
      return;
    }
    void dispatch.submit(
      {
        action: "resolve_approval",
        approval_id: approval.approval_id,
        approved,
      },
      target,
    );
  };

  const sub = useSubagentNav(sync, session, selectUserSession, launchState);
  const readOnly = isReadOnlyExternal || sub.viewingSubagent;

  return (
    <div className="remote-console" ref={mobile.consoleRootRef}>
      {!(mobile.isMobile && mobile.mobileDrawerOpen) && (
        <SkipLink targetId="remote-main-content" />
      )}
      <RemoteSidebar
        isMobile={mobile.isMobile}
        mobileDrawerOpen={mobile.mobileDrawerOpen}
        drawerAnimated={mobile.drawerAnimated}
        sidebarCollapsed={sidebar.sidebarCollapsed}
        sidebarWidth={sidebar.sidebarWidth}
        mobileDrawerRef={sidebar.mobileDrawerRef}
        searchInputRef={sidebar.searchInputRef}
        collapseSidebarBtnRef={sidebar.collapseSidebarBtnRef}
        deviceMenuRef={sidebar.deviceMenuRef}
        deviceMenuButtonRef={sidebar.deviceMenuButtonRef}
        agentMenuRef={sidebar.agentMenuRef}
        agentMenuButtonRef={sidebar.agentMenuButtonRef}
        onSidebarTouchStart={mobile.onSidebarTouchStart}
        onSidebarTouchMove={mobile.onSidebarTouchMove}
        onSidebarTouchEnd={mobile.onSidebarTouchEnd}
        onCloseMobileDrawer={mobile.closeMobileDrawer}
        onToggleSidebar={sidebar.toggleSidebar}
        resizerProps={sidebar.resizerProps}
        onNarrowSidebar={sidebar.narrowSidebar}
        onWidenSidebar={sidebar.widenSidebar}
        searchOpen={sidebar.searchOpen}
        setSearchOpen={sidebar.setSearchOpen}
        sessionSearchQuery={sidebar.sessionSearchQuery}
        setSessionSearchQuery={sidebar.setSessionSearchQuery}
        attention={sidebar.attention}
        workingSessions={sidebar.workingSessions}
        pendingApprovalsBySessionKey={sidebar.pendingApprovalsBySessionKey}
        submittingApproval={dispatch.submittingApproval}
        onOpenAttention={(entry) =>
          jumpToSession(entry.sessionKey, entry.runnerId)
        }
        onOpenWorking={(entry) =>
          entry.sessionKey
            ? jumpToSession(entry.sessionKey, entry.runnerId)
            : resumeCandidateAndClose(
                entry.runnerId,
                entry.workspaceId,
                entry.providerSessionId,
              )
        }
        onResolveAttentionApproval={resolveAttentionApproval}
        deviceList={sidebar.deviceList}
        activeRunnerId={sidebar.activeRunnerId}
        activeDevice={sidebar.activeDevice}
        deviceMenuOpen={sidebar.deviceMenuOpen}
        setDeviceMenuOpen={sidebar.setDeviceMenuOpen}
        agentMenuOpen={sidebar.agentMenuOpen}
        setAgentMenuOpen={sidebar.setAgentMenuOpen}
        isActiveRunnerHelloPending={sidebar.isActiveRunnerHelloPending}
        availableAgentsForCurrentDevice={
          sidebar.availableAgentsForCurrentDevice
        }
        totalSessionsForCurrentDevice={sidebar.totalSessionsForCurrentDevice}
        currentAgentInfo={sidebar.currentAgentInfo}
        providerFilter={sidebar.providerFilter}
        onSelectDevice={(runnerId) => {
          if (runnerId !== sidebar.activeRunnerId) {
            selectUserSession("");
            sidebar.userSelectedProviderRef.current = false;
          }
          sidebar.setSelectedRunnerId(runnerId);
          sidebar.setDeviceMenuOpen(false);
        }}
        onSelectAgent={(nextAgentType) => {
          if (
            nextAgentType !== "all" &&
            nextAgentType !== sidebar.providerFilter
          ) {
            selectUserSession("");
          }
          sidebar.userSelectedProviderRef.current = true;
          sidebar.setProviderFilter(nextAgentType);
          sidebar.setAgentMenuOpen(false);
        }}
        flatSessionsForDevice={sidebar.flatSessionsForDevice}
        visibleSessionCount={sidebar.visibleSessionCount}
        sessions={sync.snapshot.sessions}
        runners={sync.runners}
        selected={selected}
        busy={dispatch.busy}
        resumingCandidateKey={launchState.resumingCandidateKey}
        copiedSessionId={sidebar.copiedSessionId}
        pendingApprovalCounts={sidebar.pendingApprovalCounts}
        supportsCodexControl={supportsCodexControl}
        supportsUniversalPreview={supportsUniversalPreview}
        onShowMore={sidebar.showMoreSessions}
        onOpenLaunchModal={launchState.openLaunchModal}
        onSelectActiveSession={jumpToSession}
        onResumeCandidate={resumeCandidateAndClose}
        onCopySessionId={sidebar.handleCopySessionId}
        account={account}
        onOpenInsights={(targetRunner) => {
          closeMobileDrawer();
          setInsightsRunnerId(targetRunner || "all");
          setInsightsOpen(true);
        }}
        onOpenSettings={(section) => {
          closeMobileDrawer();
          settings.openSettings(section);
        }}
        onLogout={onLogout}
      />

      <main
        id="remote-main-content"
        tabIndex={-1}
        className="remote-main"
        inert={mobile.isMobile && mobile.mobileDrawerOpen ? true : undefined}
        onTouchStart={mobile.onMainTouchStart}
        onTouchMove={mobile.onMainTouchMove}
        onTouchEnd={mobile.onMainTouchEnd}
      >
        <RemoteHeader
          isMobile={mobile.isMobile}
          mobileDrawerOpen={mobile.mobileDrawerOpen}
          sidebarCollapsed={sidebar.sidebarCollapsed}
          mobileMenuBtnRef={mobile.mobileMenuBtnRef}
          expandSidebarBtnRef={sidebar.expandSidebarBtnRef}
          attention={sidebar.attention}
          workingCount={sidebar.workingSessions.length}
          isTurnExecuting={composer.isTurnExecuting}
          selected={selected}
          selectedSessionPath={sidebar.selectedSessionPath}
          session={session}
          discovered={sync.discovered}
          allKnownPlugins={sync.allKnownPlugins}
          releasingControl={releasingControl}
          sessionLoading={sync.sessionLoading}
          itemsCount={items.length}
          connected={connected}
          codexSession={codexSession}
          canTakeControl={canTakeControl}
          isReadOnlyExternal={readOnly}
          canReleaseControl={canReleaseSession}
          canDetachSession={canDetachSession}
          busy={dispatch.busy}
          copiedSessionId={sidebar.copiedSessionId}
          onOpenMobileDrawer={mobile.openMobileDrawer}
          onToggleSidebar={sidebar.toggleSidebar}
          onSelectSession={selectUserSession}
          onSelectRunnerAndProvider={(runnerId, provider) => {
            if (runnerId !== undefined) sidebar.setSelectedRunnerId(runnerId);
            if (provider !== undefined) {
              sidebar.userSelectedProviderRef.current = true;
              sidebar.setProviderFilter(provider);
            }
          }}
          onCloseMobileDrawer={() => mobile.setMobileDrawerOpen(false)}
          onCopySessionId={sidebar.handleCopySessionId}
          onNewSession={launchState.openLaunchModal}
          onOpenAttentionSingle={(entry) =>
            jumpToSession(entry.sessionKey, entry.runnerId)
          }
          onOpenCommandPalette={() => setPaletteOpen(true)}
          onFindInSession={findBar.openFind}
          onReconnect={dispatch.reconnectActiveSession}
          onReleaseControl={() =>
            void dispatch.submit({ action: "release_control" })
          }
          onDetachSession={handleDetachSession}
          subagentNav={sub}
        />

        {sync.error && (
          <div role="alert" className="remote-notice">
            {cleanBannerText(sync.error)}
            <button aria-label="关闭提示" onClick={() => sync.setError("")}>
              ×
            </button>
          </div>
        )}

        {!selected ? (
          <RemoteWelcome
            loading={sync.loading}
            hasPairedDevices={hasActiveRunner}
            isMobile={mobile.isMobile}
            runner={runner}
            launchState={launchState}
            canBrowseRemoteFs={canBrowseRemoteFs}
            onRunnerChange={(next) => {
              setRunner(next);
              sidebar.setSelectedRunnerId(next);
              launchState.setWorkspace(
                sync.runners.find((item) => item.runner_id === next)?.hello
                  ?.workspaces[0] ?? "",
              );
              launchState.setNativeId("");
              launchState.setModel("");
            }}
            onOpenFolderBrowser={() => setFolderBrowserOpen(true)}
            onOpenSettings={settings.openSettings}
            onError={sync.setError}
          />
        ) : (
          <div key={selected} className="remote-session-view remote-view-enter">
            <RemoteTimeline
              timelineRef={timelineRef}
              anchorCacheRef={timelineAnchorsRef}
              snapshotEpoch={sync.snapshotEpoch}
              session={session}
              discovered={sync.discovered}
              allKnownPlugins={sync.allKnownPlugins}
              isMobile={mobile.isMobile}
              connected={connected}
              isReadOnlyExternal={readOnly}
              releasingControl={releasingControl}
              busy={dispatch.busy}
              sessionLoading={sync.sessionLoading}
              itemsCount={items.length}
              itemGroups={itemGroups}
              planSteps={latestPlanStepsForScope(`${selected}/`)}
              isTurnExecuting={composer.isTurnExecuting}
              isWaitingFirstAssistant={isWaitingFirstAssistant}
              optimisticPrompts={composer.optimisticPrompts}
              hasInFlightPrompt={hasInFlightPrompt}
              turnFailure={turnFailure}
              latestFailure={latestFailure}
              dismissedFailure={dismissedFailure}
              hasPendingInterventions={
                approvals.length > 0 || questions.length > 0
              }
              promptAnchorEpoch={promptAnchorEpoch}
              onDismissFailure={setDismissedFailure}
              findOpen={findBar.findOpen}
              findFocusEpoch={findBar.findFocusEpoch}
              onCloseFind={findBar.closeFind}
            />
            <RemoteInterventionDock
              approvals={approvals}
              questions={questions}
              providerName={sessionProviderName}
              connected={connected}
              busy={dispatch.busy}
              submittingApproval={dispatch.submittingApproval}
              submittingQuestionId={dispatch.submittingQuestionId}
              onResolveApproval={(approvalId, approved) =>
                void dispatch.submit({
                  action: "resolve_approval",
                  approval_id: approvalId,
                  approved,
                })
              }
              onDeclineWithFeedback={(approval, feedback) =>
                submitDeclineWithFeedbackFlow({
                  approval,
                  feedback,
                  submitDecline: dispatch.submitDecline,
                  onFeedbackReady: composer.queueOrSendFeedback,
                })
              }
              onAnswerQuestion={(questionId, answer) =>
                dispatch.submit({
                  action: "answer_question",
                  question_id: questionId,
                  answer,
                })
              }
            />
            <RemoteComposer
              session={session}
              events={sync.events}
              candidate={
                session
                  ? sync.discovered.get(
                      `${session.runner_id}/${session.binding.provider_session_id}`,
                    )
                  : undefined
              }
              itemsCount={items.length}
              isMobile={mobile.isMobile}
              connected={connected}
              canTakeControl={canTakeControl}
              isReadOnlyExternal={readOnly}
              canSend={composer.canSend}
              busy={dispatch.busy}
              isTurnExecuting={composer.isTurnExecuting}
              submittingInterrupt={dispatch.submittingInterrupt}
              showContinueChip={showContinueChip}
              onContinueInterrupted={composer.sendContinuePrompt}
              text={composer.text}
              setText={composer.setText}
              attachments={composer.attachments}
              onRemoveAttachment={(idx) =>
                composer.setAttachments((prev) =>
                  prev.filter((_, i) => i !== idx),
                )
              }
              activeQueuedPrompt={composer.activeQueuedPrompt}
              onSendQueuedNow={composer.sendQueuedNow}
              onEditQueued={composer.editQueuedPrompt}
              onCancelQueued={composer.cancelQueuedPrompt}
              textareaRef={composer.textareaRef}
              fileInputRef={composer.fileInputRef}
              attachMenuRef={composer.attachMenuRef}
              attachMenuOpen={composer.attachMenuOpen}
              setAttachMenuOpen={composer.setAttachMenuOpen}
              attachQuickPromptsOpen={composer.attachQuickPromptsOpen}
              setAttachQuickPromptsOpen={composer.setAttachQuickPromptsOpen}
              permissionMode={permissionMode}
              onPermissionModeChange={(next) => {
                setPermissionMode(next);
                setPermissionModeTouched(true);
              }}
              sessionModel={composer.sessionModel}
              sessionModelOptions={sessionModelOptions}
              onSessionModelChange={composer.setSessionModel}
              effort={composer.effort}
              onEffortChange={composer.setEffort}
              adjustTextareaHeight={composer.adjustTextareaHeight}
              onFilesSelected={(files) =>
                void composer.handleFilesSelected(files)
              }
              onPasteFromClipboard={() =>
                void composer.handlePasteFromClipboardMenu()
              }
              onInsertCodeSnippet={composer.handleInsertCodeSnippet}
              onSendCurrentPrompt={composer.sendCurrentPrompt}
              onEnqueueCurrentPrompt={composer.enqueueCurrentPrompt}
              onInterrupt={composer.interruptCurrentTurn}
            />
          </div>
        )}
      </main>

      <RemoteConsoleModals
        paletteOpen={paletteOpen}
        setPaletteOpen={setPaletteOpen}
        allDeviceGroups={sidebar.allDeviceGroups}
        attention={sidebar.attention}
        sessions={sync.snapshot.sessions}
        discovered={sync.discovered}
        selected={selected}
        session={session}
        isMobile={mobile.isMobile}
        sidebarCollapsed={sidebar.sidebarCollapsed}
        showDeviceLabel={sidebar.deviceList.length > 1}
        activeRunnerId={sidebar.activeRunnerId}
        onSelectActiveSession={jumpToSession}
        onResumeCandidate={resumeCandidateAndClose}
        onToggleSidebar={sidebar.toggleSidebar}
        onOpenFindInSession={findBar.openFind}
        launchState={launchState}
        runner={runner}
        runners={sync.runners}
        selectedLaunchRunner={selectedLaunchRunner}
        folderBrowserOpen={folderBrowserOpen}
        setFolderBrowserOpen={setFolderBrowserOpen}
        requestWithIdentity={requestWithIdentity}
        onAuthorizedWorkspace={sync.authorizeWorkspaceLocally}
        insightsOpen={insightsOpen}
        setInsightsOpen={setInsightsOpen}
        insightsRunnerId={insightsRunnerId}
        setInsightsRunnerId={setInsightsRunnerId}
        settingsOpen={settings.settingsOpen}
        settingsSection={settings.settingsSection}
        onOpenSettings={settings.openSettings}
        onCloseSettings={settings.closeSettings}
        account={account}
        panelConfig={settings.panelConfig}
        setPanelConfig={settings.setPanelConfig}
        notificationPresentedAt={sync.notificationPresentedAt}
        onAccountUpdated={onAccountUpdated}
        onLoggedOut={onLoggedOut}
        onRefresh={() => sync.refresh.current()}
      />
    </div>
  );
}
