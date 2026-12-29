import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type {
  ConversationGroup,
  RemoteSession,
} from "@xiaoran7/agenthub-remote-core/fold";
import {
  clampMatchIndex,
  findMatchingTranscriptGroups,
  shouldInterceptFindInSession,
  splitHighlightSegments,
  stepMatchIndex,
} from "../src/lib/transcript-find";
import { RemoteMessageCard } from "../src/components/RemoteMessageCard";
import { RemoteToolCard } from "../src/components/RemoteToolCard";
import { RemoteActivityGroup } from "../src/components/remote/RemoteActivityGroup";
import { RemoteFindInChatBar } from "../src/components/remote/RemoteFindInChatBar";
import { RemoteHeaderMenu } from "../src/components/remote/RemoteHeaderMenu";
import { RemoteTimeline } from "../src/components/remote/RemoteTimeline";

function makeSession(): RemoteSession {
  return {
    runner_id: "runner-1",
    online: true,
    provider: "claude",
    binding: {
      hub_session_id: "hub-sess-find",
      provider_session_id: "prov-sess-find",
      workspace_path: "/workspace/agenthub",
      host_generation: "gen-1",
      control_connected: true,
      execution_state: "idle",
      current_turn_id: null,
    },
  };
}

test("findMatchingTranscriptGroups matches single items and activity groups case-insensitively across all fields", () => {
  const groups: ConversationGroup[] = [
    {
      type: "single",
      item: { id: "u-1", kind: "user", text: "Please check BuildError in CI" },
    },
    {
      type: "single",
      item: { id: "a-1", kind: "assistant", text: "raw body" },
      answerText: "Resolved builderror in webpack config.",
    },
    {
      type: "single",
      item: {
        id: "t-standalone",
        kind: "tool",
        text: "",
        title: "Run Cargo",
        command: "cargo test --workspace",
        output: "FAILED test_token_parse",
        description: "Runs Rust unit tests",
      },
    },
    {
      type: "activity_group",
      entries: [
        {
          type: "thinking",
          id: "think-1",
          text: "Need to inspect TOKEN_PARSE error carefully.",
          unclosed: false,
        },
        {
          type: "tool",
          item: {
            id: "tool-1",
            kind: "tool",
            text: "",
            title: "Read parser.rs",
            command: "cat parser.rs",
            output: "fn parse_token() {}",
            description: "Inspect parser implementation",
          },
        },
      ],
    },
  ];

  assert.deepEqual(findMatchingTranscriptGroups(groups, "   "), []);

  const buildMatches = findMatchingTranscriptGroups(groups, "builderror");
  assert.deepEqual(
    buildMatches.map((m) => [m.groupIndex, m.anchorKey, m.isActivityGroup]),
    [
      [0, "u-1", false],
      [1, "a-1", false],
    ],
  );

  const tokenMatches = findMatchingTranscriptGroups(groups, "token_parse");
  assert.deepEqual(tokenMatches, [
    {
      groupIndex: 2,
      anchorKey: "t-standalone",
      isActivityGroup: false,
      matchedEntryIds: ["t-standalone"],
    },
    {
      groupIndex: 3,
      anchorKey: "activity-think-1",
      isActivityGroup: true,
      matchedEntryIds: ["think-1"],
    },
  ]);

  const descMatches = findMatchingTranscriptGroups(groups, "parser.rs");
  assert.deepEqual(descMatches, [
    {
      groupIndex: 3,
      anchorKey: "activity-think-1",
      isActivityGroup: true,
      matchedEntryIds: ["tool-1"],
    },
  ]);

  assert.deepEqual(findMatchingTranscriptGroups(groups, "nonexistent-xyz"), []);
});

test("stepMatchIndex wraps around and clampMatchIndex bounds indices safely", () => {
  assert.equal(stepMatchIndex(0, 0, 1), 0);
  assert.equal(stepMatchIndex(0, 0, -1), 0);
  assert.equal(stepMatchIndex(0, 3, 1), 1);
  assert.equal(stepMatchIndex(2, 3, 1), 0);
  assert.equal(stepMatchIndex(0, 3, -1), 2);
  assert.equal(stepMatchIndex(1, 3, -1), 0);

  assert.equal(clampMatchIndex(5, 0), 0);
  assert.equal(clampMatchIndex(-2, 4), 0);
  assert.equal(clampMatchIndex(4, 3), 2);
  assert.equal(clampMatchIndex(1, 3), 1);
});

test("splitHighlightSegments handles case-insensitive matches and regex metacharacters", () => {
  assert.deepEqual(splitHighlightSegments("foo[0] + FOO[0]", "foo[0]"), [
    { text: "foo[0]", matched: true },
    { text: " + ", matched: false },
    { text: "FOO[0]", matched: true },
  ]);
  assert.deepEqual(splitHighlightSegments("no hit", "xyz"), [
    { text: "no hit", matched: false },
  ]);
});

test("splitHighlightSegments and findMatchingTranscriptGroups preserve original indices around Unicode case-expanding characters", () => {
  // 'İ' (\u0130) expands to 2 UTF-16 code units ('i\u0307') under toLowerCase().
  assert.deepEqual(splitHighlightSegments("İfoo", "foo"), [
    { text: "İ", matched: false },
    { text: "foo", matched: true },
  ]);
  assert.deepEqual(splitHighlightSegments("AİZ", "z"), [
    { text: "Aİ", matched: false },
    { text: "Z", matched: true },
  ]);
  assert.deepEqual(splitHighlightSegments("AİZ", "a"), [
    { text: "A", matched: true },
    { text: "İZ", matched: false },
  ]);
  assert.deepEqual(splitHighlightSegments("İfooİbar", "İ"), [
    { text: "İ", matched: true },
    { text: "foo", matched: false },
    { text: "İ", matched: true },
    { text: "bar", matched: false },
  ]);

  const unicodeGroups: ConversationGroup[] = [
    {
      type: "single",
      item: { id: "u-unicode-1", kind: "assistant", text: "İfoo and AİZ" },
    },
  ];
  assert.equal(findMatchingTranscriptGroups(unicodeGroups, "foo").length, 1);
  assert.equal(findMatchingTranscriptGroups(unicodeGroups, "z").length, 1);
  assert.equal(findMatchingTranscriptGroups(unicodeGroups, "İ").length, 1);
});

test("shouldInterceptFindInSession intercepts only when session is active and no modal owns focus", () => {
  assert.equal(
    shouldInterceptFindInSession({
      hasActiveSession: true,
      hasBlockingModalOpen: false,
      hasOpenDomModal: false,
      activeElement: { closest: () => null },
    }),
    true,
  );
  assert.equal(
    shouldInterceptFindInSession({
      hasActiveSession: false,
      hasBlockingModalOpen: false,
    }),
    false,
  );
  assert.equal(
    shouldInterceptFindInSession({
      hasActiveSession: true,
      hasBlockingModalOpen: true,
    }),
    false,
  );
  assert.equal(
    shouldInterceptFindInSession({
      hasActiveSession: true,
      hasBlockingModalOpen: false,
      hasOpenDomModal: true,
    }),
    false,
  );
  assert.equal(
    shouldInterceptFindInSession({
      hasActiveSession: true,
      hasBlockingModalOpen: false,
      activeElement: { closest: () => ({}) },
    }),
    false,
  );
});

test("RemoteFindInChatBar renders 0/0 with disabled nav buttons when empty and current/total when matched", () => {
  const emptyMarkup = renderToStaticMarkup(
    createElement(RemoteFindInChatBar, {
      query: "missing",
      onQueryChange: () => {},
      matchCount: 0,
      currentMatch: 0,
      onPrev: () => {},
      onNext: () => {},
      onClose: () => {},
    }),
  );
  assert.match(emptyMarkup, /role="search"/);
  assert.match(emptyMarkup, />0\/0<\/span>/);
  assert.match(emptyMarkup, /disabled="" aria-label="上一处匹配"/);
  assert.match(emptyMarkup, /disabled="" aria-label="下一处匹配"/);
  assert.match(emptyMarkup, /关闭/);

  const matchedMarkup = renderToStaticMarkup(
    createElement(RemoteFindInChatBar, {
      query: "error",
      onQueryChange: () => {},
      matchCount: 5,
      currentMatch: 1,
      onPrev: () => {},
      onNext: () => {},
      onClose: () => {},
    }),
  );
  assert.match(matchedMarkup, />2\/5<\/span>/);
  assert.doesNotMatch(matchedMarkup, /disabled="" aria-label="上一处匹配"/);
  assert.doesNotMatch(matchedMarkup, /disabled="" aria-label="下一处匹配"/);
});

test("RemoteActivityGroup expands programmatically when forceOpen is true and highlights tool and thinking matches", () => {
  const entries: Extract<
    ConversationGroup,
    { type: "activity_group" }
  >["entries"] = [
    {
      type: "thinking",
      id: "think-needle",
      text: "Investigating NeedleFailure in worker",
      unclosed: false,
    },
    {
      type: "tool",
      item: {
        id: "tool-needle",
        kind: "tool",
        title: "Run tests",
        command: "npm test -- needlefailure",
        output: "Error: NeedleFailure at line 42",
        text: "",
        status: "failed",
      },
    },
  ];

  // Non-active cluster stays collapsed even when highlightQuery is present.
  const collapsedMarkup = renderToStaticMarkup(
    createElement(RemoteActivityGroup, {
      entries,
      anchorKey: "activity-think-needle",
      forceOpen: false,
      highlightQuery: "needlefailure",
      isActiveMatch: false,
    }),
  );
  assert.doesNotMatch(collapsedMarkup, /remote-activity-group-body/);

  // Active matched cluster opens and highlights both thinking and matching tool card.
  const activeMarkup = renderToStaticMarkup(
    createElement(RemoteActivityGroup, {
      entries,
      anchorKey: "activity-think-needle",
      forceOpen: true,
      highlightQuery: "needlefailure",
      isActiveMatch: true,
      activeMatchedEntryIds: ["think-needle", "tool-needle"],
    }),
  );
  assert.match(activeMarkup, /remote-activity-group-body/);
  assert.match(activeMarkup, /data-find-match="active"/);
  assert.match(
    activeMarkup,
    /<mark class="remote-find-mark is-active" data-find-active="true">NeedleFailure<\/mark>/,
  );
  assert.match(
    activeMarkup,
    /<mark class="remote-find-mark is-active" data-find-active="true">needlefailure<\/mark>/,
  );
});

test("RemoteMessageCard highlights markdown paragraphs and fenced code blocks with distinct active styling", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteMessageCard, {
      item: {
        id: "msg-1",
        kind: "assistant",
        text: "Found `TargetToken` in output:\n\n```ts\nconst x = targetToken;\n```",
      },
      isStreamingThis: false,
      providerName: "Claude",
      anchorKey: "msg-1",
      highlightQuery: "targettoken",
      isActiveMatch: true,
    }),
  );
  assert.match(markup, /data-find-match="active"/);
  assert.match(
    markup,
    /<mark class="remote-find-mark is-active" data-find-active="true">TargetToken<\/mark>/,
  );
  assert.match(
    markup,
    /<mark class="remote-find-mark is-active" data-find-active="true">targetToken<\/mark>/,
  );
});

test("RemoteToolCard highlights interactive question headers, prompts, and options", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteToolCard, {
      item: {
        id: "tool-question-1",
        kind: "tool",
        title: "AskUserQuestion",
        command: JSON.stringify({
          questions: [
            {
              header: "DeployTarget",
              question: "Which DeployTarget should we use?",
              options: [
                {
                  label: "Canary DeployTarget",
                  description: "Roll out to canary first",
                  preview: "env=canary-deploytarget",
                },
              ],
            },
          ],
        }),
        text: "",
        status: "completed",
      },
      anchorKey: "tool-question-1",
      forceOpen: true,
      highlightQuery: "deploytarget",
      isActiveMatch: true,
    }),
  );
  const marks = markup.match(
    /<mark class="remote-find-mark is-active" data-find-active="true">[^<]+<\/mark>/g,
  );
  assert.equal(marks?.length, 4);
});

test("RemoteTimeline expands folded history beyond 80 groups when an older match is active", () => {
  const itemGroups: ConversationGroup[] = Array.from(
    { length: 100 },
    (_, index) => ({
      type: "single",
      item: {
        id: `msg-${index}`,
        kind: index % 2 === 0 ? "user" : "assistant",
        text:
          index === 5
            ? "Ancient folded error: FOLDED_NEEDLE_99"
            : `Regular turn message #${index}`,
      },
    }),
  );

  const markup = renderToStaticMarkup(
    createElement(RemoteTimeline, {
      timelineRef: { current: null },
      session: makeSession(),
      discovered: new Map(),
      isMobile: false,
      connected: true,
      isReadOnlyExternal: false,
      releasingControl: false,
      busy: false,
      sessionLoading: false,
      itemsCount: itemGroups.length,
      itemGroups,
      isTurnExecuting: false,
      isWaitingFirstAssistant: false,
      optimisticPrompts: [],
      hasInFlightPrompt: false,
      turnFailure: null,
      dismissedFailure: null,
      hasPendingInterventions: false,
      promptAnchorEpoch: 0,
      onDismissFailure: () => {},
      findOpen: true,
      initialFindQuery: "FOLDED_NEEDLE_99",
      onCloseFind: () => {},
    }),
  );

  assert.match(markup, /class="remote-find-bar"/);
  assert.match(markup, />1\/1<\/span>/);
  assert.match(markup, /data-anchor-key="msg-5"/);
  assert.match(
    markup,
    /<mark class="remote-find-mark is-active" data-find-active="true">FOLDED_NEEDLE_99<\/mark>/,
  );
});

test("RemoteHeaderMenu accepts onFindInSession handler without breaking collapsed render", () => {
  const markup = renderToStaticMarkup(
    createElement(RemoteHeaderMenu, {
      selectedSessionKey: "runner-1/hub-sess-find",
      session: makeSession(),
      connected: true,
      codexSession: false,
      canTakeControl: false,
      canReleaseControl: true,
      canDetachSession: true,
      releasingControl: false,
      busy: false,
      copiedSessionId: null,
      onCopySessionId: () => {},
      onFindInSession: () => {},
      onReconnect: () => {},
      onReleaseControl: () => {},
      onDetachSession: () => {},
    }),
  );
  assert.match(markup, /aria-label="更多会话操作"/);
});
