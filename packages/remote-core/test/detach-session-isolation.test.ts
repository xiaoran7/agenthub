import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationItems,
  extractLivePlanStepsFromItems,
  latestPlanStepsForScope,
  latestTurnFailure,
  type RemoteEvent,
} from "../src/index.js";

function makeErrorEvent(
  cursor: number,
  message: string,
  options: {
    turnId?: string;
    willRetry?: boolean;
    hubSessionId?: string;
    envelopeHubSessionId?: string;
    withBinding?: boolean;
  } = {},
): RemoteEvent {
  const {
    turnId = "turn-1",
    willRetry = false,
    hubSessionId,
    envelopeHubSessionId,
    withBinding = false,
  } = options;
  return {
    cursor,
    runner_id: "r1",
    ...(envelopeHubSessionId ? { hub_session_id: envelopeHubSessionId } : {}),
    payload: {
      type: "event",
      event: {
        kind: "error",
        ...(hubSessionId && !withBinding
          ? { hub_session_id: hubSessionId, binding: null }
          : {}),
        ...(hubSessionId && withBinding
          ? {
              binding: {
                hub_session_id: hubSessionId,
                provider_session_id: `prov-${hubSessionId}`,
                workspace_path: "/workspace/agenthub",
                host_generation: "gen-1",
                control_connected: true,
                execution_state: "running",
                current_turn_id: turnId,
              },
            }
          : {}),
        raw: {
          params: {
            turnId,
            willRetry,
            error: { message },
          },
        },
      },
    },
  };
}

function makeDetachReceipt(
  cursor: number,
  options: {
    clientCmdId?: string;
    hubSessionId?: string;
    envelopeHubSessionId?: string;
    status?: string;
    detached?: boolean;
    receiptReplay?: boolean;
  } = {},
): RemoteEvent {
  const {
    clientCmdId = `cmd-detach-${cursor}`,
    hubSessionId,
    envelopeHubSessionId,
    status = "accepted",
    detached = true,
    receiptReplay,
  } = options;
  return {
    cursor,
    runner_id: "r1",
    ...(envelopeHubSessionId ? { hub_session_id: envelopeHubSessionId } : {}),
    payload: {
      type: "receipt",
      ...(receiptReplay !== undefined ? { receipt_replay: receiptReplay } : {}),
      receipt: {
        client_cmd_id: clientCmdId,
        ...(hubSessionId ? { hub_session_id: hubSessionId } : {}),
        status,
        result: { detached },
      },
    },
  };
}

function makeSessionDetachedEvent(
  cursor: number,
  options: {
    hubSessionId?: string;
    envelopeHubSessionId?: string;
  } = {},
): RemoteEvent {
  const { hubSessionId, envelopeHubSessionId } = options;
  return {
    cursor,
    runner_id: "r1",
    ...(envelopeHubSessionId ? { hub_session_id: envelopeHubSessionId } : {}),
    payload: {
      type: "event",
      event: {
        kind: "session_detached",
        ...(hubSessionId ? { hub_session_id: hubSessionId } : {}),
        binding: null,
      },
    },
  };
}

function makeRunningTurnFixture(hubSessionId?: string): RemoteEvent[] {
  const hubFields = hubSessionId ? { hub_session_id: hubSessionId } : {};
  return [
    {
      cursor: 1,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "turn/started",
          ...hubFields,
          raw: { params: { turnId: "turn-active-1" } },
        },
      },
    },
    {
      cursor: 2,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "item/agentMessage/delta",
          ...hubFields,
          raw: {
            params: {
              turnId: "turn-active-1",
              itemId: "msg-active-1",
              delta: "<thinking>正在分析当前变更",
            },
          },
        },
      },
    },
    {
      cursor: 3,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "item/started",
          ...hubFields,
          raw: {
            params: {
              turnId: "turn-active-1",
              item: {
                id: "tool-fg-1",
                type: "commandExecution",
                command: "npm test",
              },
            },
          },
        },
      },
    },
    {
      cursor: 4,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "item/started",
          ...hubFields,
          raw: {
            params: {
              turnId: "turn-active-1",
              item: {
                id: "tool-bg-1",
                type: "commandExecution",
                command: "npm run dev",
                background: true,
              },
            },
          },
        },
      },
    },
    {
      cursor: 5,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "turn/plan/updated",
          ...hubFields,
          raw: {
            params: {
              turnId: "turn-active-1",
              plan: [
                { step: "Inspect diff", status: "completed" },
                { step: "Run checks", status: "in_progress" },
              ],
            },
          },
        },
      },
    },
  ];
}

test("latestTurnFailure isolates cross-session events without binding and preserves legacy single-session compatibility", () => {
  const hubA = "hub-iso-a";
  const hubB = "hub-iso-b";

  const errorA = makeErrorEvent(1, "Session A upstream failure", {
    turnId: "turn-a1",
    willRetry: true,
    hubSessionId: hubA,
  });
  const errorBWithoutBinding = makeErrorEvent(2, "Session B rate limit", {
    turnId: "turn-b1",
    willRetry: false,
    hubSessionId: hubB,
  });
  const turnStartBWithoutBinding: RemoteEvent = {
    cursor: 3,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        hub_session_id: hubB,
        raw: { params: { turnId: "turn-b2" } },
      },
    },
  };
  const turnCompleteBNullBinding: RemoteEvent = {
    cursor: 4,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/completed",
        hub_session_id: hubB,
        binding: null,
        raw: { params: { turn: { id: "turn-b2", status: "completed" } } },
      },
    },
  };

  // Session B error without binding does not leak into Session A.
  assert.equal(latestTurnFailure([errorBWithoutBinding], hubA), null);
  assert.deepEqual(latestTurnFailure([errorBWithoutBinding], hubB), {
    turnId: "turn-b1",
    message: "Session B rate limit",
    retrying: false,
  });

  // Session B error, turn/started, and turn/completed without binding do not affect Session A's failure.
  assert.deepEqual(
    latestTurnFailure(
      [
        errorA,
        errorBWithoutBinding,
        turnStartBWithoutBinding,
        turnCompleteBNullBinding,
      ],
      hubA,
    ),
    {
      turnId: "turn-a1",
      message: "Session A upstream failure",
      retrying: true,
    },
  );

  // Legacy single-session events omitting hub_session_id and binding continue to work.
  const legacyError = makeErrorEvent(1, "Legacy error", {
    turnId: "turn-leg-1",
    willRetry: true,
  });
  const legacyStart: RemoteEvent = {
    cursor: 2,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turnId: "turn-leg-2" } },
      },
    },
  };
  assert.deepEqual(latestTurnFailure([legacyError], hubA), {
    turnId: "turn-leg-1",
    message: "Legacy error",
    retrying: true,
  });
  assert.equal(latestTurnFailure([legacyError, legacyStart], hubA), null);
});

test("latestTurnFailure settles retrying on matching session_detached and non-replayed accepted detach_session receipts", () => {
  const hubA = "hub-fail-detach-a";
  const hubB = "hub-fail-detach-b";

  const retryingA = makeErrorEvent(1, "Transient 429, retrying", {
    turnId: "turn-da1",
    willRetry: true,
    hubSessionId: hubA,
    withBinding: true,
  });

  // Ignored frames: replay detach receipt, rejected receipt, detached:false receipt, and other-session detach event/receipt.
  const ignoredFrames: RemoteEvent[] = [
    makeDetachReceipt(2, { hubSessionId: hubA, receiptReplay: true }),
    makeDetachReceipt(3, { hubSessionId: hubA, status: "rejected" }),
    makeDetachReceipt(4, { hubSessionId: hubA, detached: false }),
    makeDetachReceipt(5, { hubSessionId: hubB }),
    makeSessionDetachedEvent(6, { hubSessionId: hubB }),
  ];

  assert.deepEqual(latestTurnFailure([retryingA, ...ignoredFrames], hubA), {
    turnId: "turn-da1",
    message: "Transient 429, retrying",
    retrying: true,
  });

  // Matching session_detached settles retrying -> false while preserving message & turnId.
  const detachedA = makeSessionDetachedEvent(7, { hubSessionId: hubA });
  assert.deepEqual(
    latestTurnFailure([retryingA, ...ignoredFrames, detachedA], hubA),
    {
      turnId: "turn-da1",
      message: "Transient 429, retrying",
      retrying: false,
    },
  );

  // Matching non-replayed accepted detach_session receipt (via receipt.hub_session_id or envelope.hub_session_id) settles retrying -> false.
  const detachReceiptA = makeDetachReceipt(8, { envelopeHubSessionId: hubA });
  assert.deepEqual(
    latestTurnFailure([retryingA, ...ignoredFrames, detachReceiptA], hubA),
    {
      turnId: "turn-da1",
      message: "Transient 429, retrying",
      retrying: false,
    },
  );

  // No prior failure stays null on detach.
  assert.equal(latestTurnFailure([detachedA], hubA), null);
  assert.equal(latestTurnFailure([detachReceiptA], hubA), null);
});

test("foldEventsInto closes thinking, running tools, and planSteps on session_detached and recovers after re-attach", () => {
  const hubA = "hub-fold-detach-event";
  const scope = `r1/${hubA}/`;
  const running = makeRunningTurnFixture(hubA);

  const beforeDetach = conversationItems(running, [], scope, "turn-active-1");
  assert.equal(
    beforeDetach
      .find((item) => item.id === "msg-active-1")
      ?.text.includes("</thinking>"),
    false,
  );
  assert.equal(
    beforeDetach.find((item) => item.id === "tool-fg-1")?.status,
    "running",
  );
  assert.equal(
    beforeDetach.find((item) => item.id === "tool-bg-1")?.status,
    "running",
  );
  assert.equal(latestPlanStepsForScope(scope).length, 2);

  // Incremental fold receiving matching session_detached settles all runtime state even with stale activeTurnId.
  const detached = makeSessionDetachedEvent(6, { hubSessionId: hubA });
  const afterDetach = conversationItems(
    [...running, detached],
    [],
    scope,
    "turn-active-1",
  );
  assert.equal(
    afterDetach.find((item) => item.id === "msg-active-1")?.text,
    "<thinking>正在分析当前变更</thinking>",
  );
  for (const toolId of ["tool-fg-1", "tool-bg-1"]) {
    const tool = afterDetach.find((item) => item.id === toolId);
    assert.equal(tool?.status, "failed");
    assert.equal(tool?.background, false);
  }
  assert.deepEqual(latestPlanStepsForScope(scope), []);
  assert.deepEqual(
    extractLivePlanStepsFromItems(
      afterDetach,
      latestPlanStepsForScope(scope),
      false,
    ),
    [],
  );

  // After re-attach, a new turn/started resumes normally with fresh plan steps and tools.
  const turn2Events: RemoteEvent[] = [
    {
      cursor: 7,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "turn/started",
          hub_session_id: hubA,
          raw: { params: { turnId: "turn-reattach-2" } },
        },
      },
    },
    {
      cursor: 8,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "turn/plan/updated",
          hub_session_id: hubA,
          raw: {
            params: {
              turnId: "turn-reattach-2",
              plan: [
                { step: "Continue after re-attach", status: "in_progress" },
              ],
            },
          },
        },
      },
    },
    {
      cursor: 9,
      runner_id: "r1",
      payload: {
        type: "event",
        event: {
          kind: "item/started",
          hub_session_id: hubA,
          raw: {
            params: {
              turnId: "turn-reattach-2",
              item: {
                id: "tool-reattach-2",
                type: "commandExecution",
                command: "npm run typecheck",
              },
            },
          },
        },
      },
    },
  ];
  const afterReattach = conversationItems(
    [...running, detached, ...turn2Events],
    [],
    scope,
    "turn-reattach-2",
  );
  assert.equal(
    afterReattach.find((item) => item.id === "tool-reattach-2")?.status,
    "running",
  );
  assert.deepEqual(latestPlanStepsForScope(scope), [
    { step: "Continue after re-attach", status: "in_progress" },
  ]);
});

test("foldEventsInto closes runtime state on non-replayed accepted detach_session receipt and ignores replays or other sessions", () => {
  const hubA = "hub-fold-detach-receipt";
  const hubB = "hub-fold-other";
  const scope = `r1/${hubA}/`;
  const running = makeRunningTurnFixture(hubA);

  // Ignored frames must not close thinking, running tools, or plan steps.
  const ignoredFrames: RemoteEvent[] = [
    makeDetachReceipt(6, { hubSessionId: hubA, receiptReplay: true }),
    makeDetachReceipt(7, { hubSessionId: hubA, status: "rejected" }),
    makeDetachReceipt(8, { hubSessionId: hubA, detached: false }),
    makeDetachReceipt(9, { hubSessionId: hubB }),
    makeSessionDetachedEvent(10, { hubSessionId: hubB }),
  ];

  const afterIgnored = conversationItems(
    [...running, ...ignoredFrames],
    [],
    scope,
    "turn-active-1",
  );
  assert.equal(
    afterIgnored
      .find((item) => item.id === "msg-active-1")
      ?.text.includes("</thinking>"),
    false,
  );
  assert.equal(
    afterIgnored.find((item) => item.id === "tool-fg-1")?.status,
    "running",
  );
  assert.equal(
    afterIgnored.find((item) => item.id === "tool-bg-1")?.status,
    "running",
  );
  assert.equal(latestPlanStepsForScope(scope).length, 2);

  // Accepted non-replay detach_session receipt for hubA closes everything.
  const acceptedDetach = makeDetachReceipt(11, { hubSessionId: hubA });
  const afterDetach = conversationItems(
    [...running, ...ignoredFrames, acceptedDetach],
    [],
    scope,
    "turn-active-1",
  );
  assert.equal(
    afterDetach.find((item) => item.id === "msg-active-1")?.text,
    "<thinking>正在分析当前变更</thinking>",
  );
  assert.equal(
    afterDetach.find((item) => item.id === "tool-fg-1")?.status,
    "failed",
  );
  assert.equal(
    afterDetach.find((item) => item.id === "tool-bg-1")?.status,
    "failed",
  );
  assert.deepEqual(latestPlanStepsForScope(scope), []);

  // Without runner/hub scope prefix, fold still isolates against other-session detach using observed event hub_session_id.
  const opaqueScope = "opaque-detach-scope";
  const afterOpaqueOther = conversationItems(
    [
      ...running,
      makeSessionDetachedEvent(10, { hubSessionId: hubB }),
      makeDetachReceipt(11, { hubSessionId: hubB }),
    ],
    [],
    opaqueScope,
    "turn-active-1",
  );
  assert.equal(
    afterOpaqueOther.find((item) => item.id === "tool-fg-1")?.status,
    "running",
  );
  assert.equal(latestPlanStepsForScope(opaqueScope).length, 2);
});
