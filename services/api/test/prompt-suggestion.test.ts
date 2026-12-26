import assert from "node:assert/strict";
import test from "node:test";

import { validateRemoteEventRaw } from "../src/remote-event-validation.js";

test("the gateway accepts only bounded prompt suggestions for a bound session", () => {
  const event = {
    kind: "turn/promptSuggestion/updated",
    hub_session_id: "hub",
    raw: { params: { turnId: "turn", text: "运行测试" } },
  };
  assert.doesNotThrow(() => validateRemoteEventRaw(event, false));
  assert.throws(() =>
    validateRemoteEventRaw({ ...event, hub_session_id: null }, false),
  );
  assert.throws(() =>
    validateRemoteEventRaw(
      { ...event, raw: { params: { turnId: "turn", text: "测".repeat(342) } } },
      false,
    ),
  );
});
