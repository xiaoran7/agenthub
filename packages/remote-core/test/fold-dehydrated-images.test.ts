import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationItems,
  type RemoteCommandRecord,
  type RemoteEvent,
} from "../src/fold.js";
import { stripRedundantDehydratedImageLabels } from "../src/message-images.js";

test("removing image labels preserves spacing inside the original prompt", () => {
  const images = [{ name: "a.png", media_type: "image/png", data: "YQ==" }];
  assert.equal(
    stripRedundantDehydratedImageLabels("a  b\tc  [附件: a.png]  d", images),
    "a  b\tc d",
  );
});

test("dehydrated send_prompt and connect.initial_prompt with inline snapshot images deduplicate to a single user item", () => {
  const inlinePng = "iVBORw0KGgo=";
  const dehydratedSendCmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "client-img-1",
      hub_session_id: "hub-img-1",
      host_generation: "gen-1",
      command: {
        action: "send_prompt",
        text: "帮我分析这张报错截图",
        attachments: [
          {
            name: "error.png",
            media_type: "image/png",
            encoding: "base64",
            data: "",
          },
        ],
      },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-img-1" } } },
  };
  const snapshot: RemoteEvent = {
    cursor: 10,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        binding: {
          hub_session_id: "hub-img-1",
          provider_session_id: "prov-img-1",
          workspace_path: "/ws/demo",
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "running",
          current_turn_id: "turn-img-1",
        },
        raw: {
          params: {
            items: [
              {
                id: "snap-u1",
                role: "user",
                kind: "message",
                text: "帮我分析这张报错截图",
                images: [
                  {
                    media_type: "image/png",
                    data: inlinePng,
                    name: "error.png",
                  },
                ],
              },
            ],
          },
        },
      },
    },
  };
  const turnStarted: RemoteEvent = {
    cursor: 11,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: "turn-img-1" } } },
      },
    },
  };

  const beforeStart = conversationItems(
    [snapshot],
    [dehydratedSendCmd],
    "r1/hub-dehydrated-send/",
    "turn-img-1",
  );
  const beforeUsers = beforeStart.filter((item) => item.kind === "user");
  assert.equal(beforeUsers.length, 1);
  assert.equal(beforeUsers[0]?.images?.length, 1);

  const afterStart = conversationItems(
    [snapshot, turnStarted],
    [dehydratedSendCmd],
    "r1/hub-dehydrated-send/",
    "turn-img-1",
  );
  const afterUsers = afterStart.filter((item) => item.kind === "user");
  assert.equal(afterUsers.length, 1);
  assert.equal(afterUsers[0]?.images?.length, 1);

  const dehydratedConnectCmd: RemoteCommandRecord = {
    command: {
      client_cmd_id: "client-init-img-1",
      hub_session_id: "hub-img-2",
      host_generation: "gen-1",
      command: {
        action: "connect",
        mode: "create",
        workspace_path: "/ws/demo",
        initial_prompt: {
          text: "先看这两张架构图",
          attachments: [
            {
              name: "arch-1.png",
              media_type: "image/png",
              encoding: "base64",
              data: "",
            },
            {
              name: "arch-2.png",
              media_type: "image/png",
              encoding: "base64",
              data: "",
            },
          ],
        },
      },
    },
    receipt: { status: "accepted", result: { turn: { id: "turn-img-2" } } },
  };
  const multiImgSnapshot: RemoteEvent = {
    cursor: 20,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        binding: {
          hub_session_id: "hub-img-2",
          provider_session_id: "prov-img-2",
          workspace_path: "/ws/demo",
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "running",
          current_turn_id: "turn-img-2",
        },
        raw: {
          params: {
            items: [
              {
                id: "snap-u2",
                role: "user",
                kind: "message",
                text: "先看这两张架构图",
                images: [
                  {
                    media_type: "image/png",
                    data: inlinePng,
                    name: "arch-1.png",
                  },
                  {
                    media_type: "image/png",
                    data: inlinePng,
                    name: "arch-2.png",
                  },
                ],
              },
            ],
          },
        },
      },
    },
  };
  const multiImgTurnStarted: RemoteEvent = {
    cursor: 21,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: "turn-img-2" } } },
      },
    },
  };

  const multiItems = conversationItems(
    [multiImgSnapshot, multiImgTurnStarted],
    [dehydratedConnectCmd],
    "r1/hub-dehydrated-connect-multi/",
    "turn-img-2",
  );
  const multiUsers = multiItems.filter((item) => item.kind === "user");
  assert.equal(multiUsers.length, 1);
  assert.equal(multiUsers[0]?.images?.length, 2);
});

test("dehydrated image-only prompts deduplicate only when attachment labels and counts match, without collapsing distinct prompts", () => {
  const inlinePng = "iVBORw0KGgo=";
  const makeSnapshot = (
    hubId: string,
    turnId: string,
    text: string,
    imageNames: string[],
  ): RemoteEvent => ({
    cursor: 30,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "history/snapshot",
        binding: {
          hub_session_id: hubId,
          provider_session_id: `prov-${hubId}`,
          workspace_path: "/ws/demo",
          host_generation: "gen-1",
          control_connected: true,
          execution_state: "running",
          current_turn_id: turnId,
        },
        raw: {
          params: {
            items: [
              {
                id: `snap-${turnId}`,
                role: "user",
                kind: "message",
                text,
                images: imageNames.map((name) => ({
                  media_type: "image/png",
                  data: inlinePng,
                  name,
                })),
              },
            ],
          },
        },
      },
    },
  });
  const makeTurnStarted = (turnId: string): RemoteEvent => ({
    cursor: 31,
    runner_id: "r1",
    payload: {
      type: "event",
      event: {
        kind: "turn/started",
        raw: { params: { turn: { id: turnId } } },
      },
    },
  });
  const makeDehydratedCmd = (
    id: string,
    hubId: string,
    turnId: string,
    text: string,
    attachmentNames: string[],
  ): RemoteCommandRecord => ({
    command: {
      client_cmd_id: id,
      hub_session_id: hubId,
      host_generation: "gen-1",
      command: {
        action: "send_prompt",
        text,
        attachments: attachmentNames.map((name) => ({
          name,
          media_type: "image/png",
          encoding: "base64",
          data: "",
        })),
      },
    },
    receipt: { status: "accepted", result: { turn: { id: turnId } } },
  });

  // 1. Matching image-only prompt (empty text) claims snapshot item.
  const imgOnlyEmpty = conversationItems(
    [makeSnapshot("h1", "t1", "", ["only.png"]), makeTurnStarted("t1")],
    [makeDehydratedCmd("c1", "h1", "t1", "", ["only.png"])],
    "r1/img-only-empty/",
    "t1",
  );
  assert.equal(imgOnlyEmpty.filter((item) => item.kind === "user").length, 1);

  // 2. Matching image-only prompt with default "请查看附件：" text claims snapshot item.
  const imgOnlyDefaultCopy = conversationItems(
    [
      makeSnapshot("h2", "t2", "请查看附件：only.png", ["only.png"]),
      makeTurnStarted("t2"),
    ],
    [makeDehydratedCmd("c2", "h2", "t2", "请查看附件：only.png", ["only.png"])],
    "r1/img-only-default-copy/",
    "t2",
  );
  assert.equal(
    imgOnlyDefaultCopy.filter((item) => item.kind === "user").length,
    1,
  );

  // 3. Same text but different attachment name must NOT falsely collapse.
  const diffNameSameText = conversationItems(
    [makeSnapshot("h3", "t3", "请看图", ["a.png"]), makeTurnStarted("t3")],
    [makeDehydratedCmd("c3", "h3", "t3", "请看图", ["b.png"])],
    "r1/diff-name-same-text/",
    "t3",
  );
  assert.equal(
    diffNameSameText.filter((item) => item.kind === "user").length,
    2,
  );

  // 4. Distinct image-only prompts (different filename) must NOT falsely collapse.
  const diffImgOnly = conversationItems(
    [makeSnapshot("h4", "t4", "", ["a.png"]), makeTurnStarted("t4")],
    [makeDehydratedCmd("c4", "h4", "t4", "", ["b.png"])],
    "r1/diff-img-only/",
    "t4",
  );
  assert.equal(diffImgOnly.filter((item) => item.kind === "user").length, 2);

  // 5. Image-only prompt with fewer attachments than snapshot must NOT falsely collapse.
  const subsetImgOnly = conversationItems(
    [makeSnapshot("h5", "t5", "", ["a.png", "b.png"]), makeTurnStarted("t5")],
    [makeDehydratedCmd("c5", "h5", "t5", "", ["a.png"])],
    "r1/subset-img-only/",
    "t5",
  );
  assert.equal(subsetImgOnly.filter((item) => item.kind === "user").length, 2);

  // 6. Duplicate filename count mismatch (2x dup.png vs 1x dup.png) must NOT falsely collapse.
  const dupCountMismatch = conversationItems(
    [makeSnapshot("h6", "t6", "", ["dup.png"]), makeTurnStarted("t6")],
    [makeDehydratedCmd("c6", "h6", "t6", "", ["dup.png", "dup.png"])],
    "r1/dup-count-mismatch/",
    "t6",
  );
  assert.equal(
    dupCountMismatch.filter((item) => item.kind === "user").length,
    2,
  );
});
