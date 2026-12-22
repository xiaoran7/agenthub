import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { copyTextToClipboard } from "../src/lib/clipboard";

function stubGlobal(t: TestContext, key: string, value: unknown): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  t.after(() => {
    if (original) {
      Object.defineProperty(globalThis, key, original);
    } else {
      Reflect.deleteProperty(globalThis, key);
    }
  });
  Object.defineProperty(globalThis, key, { configurable: true, value });
}

test("copyTextToClipboard rejects empty text and uses navigator.clipboard.writeText when available", async (t) => {
  assert.equal(await copyTextToClipboard(""), false);

  let copied = "";
  stubGlobal(t, "navigator", {
    clipboard: {
      writeText: async (text: string) => {
        copied = text;
      },
    },
  });

  assert.equal(await copyTextToClipboard("hello-world"), true);
  assert.equal(copied, "hello-world");
});

test("copyTextToClipboard falls back to execCommand and honors its boolean result", async (t) => {
  stubGlobal(t, "navigator", {
    clipboard: {
      writeText: async () => {
        throw new Error("denied");
      },
    },
  });

  let execResult = true;
  let removed = false;
  const fakeBody = {
    appendChild(node: { parentNode: unknown }) {
      node.parentNode = fakeBody;
    },
    removeChild(node: { parentNode: unknown }) {
      node.parentNode = null;
      removed = true;
    },
  };
  stubGlobal(t, "document", {
    body: fakeBody,
    createElement: () => ({
      value: "",
      style: {},
      parentNode: null,
      setAttribute() {},
      focus() {},
      select() {},
      setSelectionRange() {},
    }),
    execCommand: () => execResult,
  });

  assert.equal(await copyTextToClipboard("fallback-ok"), true);
  assert.equal(removed, true);

  execResult = false;
  removed = false;
  assert.equal(await copyTextToClipboard("fallback-fail"), false);
  assert.equal(removed, true);
});
