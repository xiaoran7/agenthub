import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Select } from "../src/components/Select";
import { RemoteCommandPalette } from "../src/components/remote/RemoteCommandPalette";
import {
  activateDialogFocus,
  collectDialogInertSiblings,
} from "../src/lib/dialog-focus";
import type { AttentionEntry, DeviceGroup } from "../src/lib/session-tree";

function createFakeDom() {
  class FakeElement {
    tagName: string;
    parentElement: FakeElement | null = null;
    children: FakeElement[] = [];
    inert = false;
    isConnected = true;
    offsetParent: FakeElement | null = null;
    ownerDocument: FakeDocument;
    private attrs = new Map<string, string>();
    private focusable: boolean;

    constructor(
      doc: FakeDocument,
      tagName: string,
      opts?: { focusable?: boolean; attrs?: Record<string, string> },
    ) {
      this.ownerDocument = doc;
      this.tagName = tagName.toUpperCase();
      this.focusable = opts?.focusable ?? false;
      if (this.focusable) this.offsetParent = this;
      for (const [k, v] of Object.entries(opts?.attrs ?? {})) {
        this.attrs.set(k, v);
      }
    }

    appendChild(child: FakeElement): FakeElement {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    hasAttribute(name: string): boolean {
      return this.attrs.has(name);
    }

    contains(target: FakeElement | null): boolean {
      let cur = target;
      while (cur !== null) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    focus(): void {
      this.ownerDocument.activeElement = this;
    }

    querySelector<T = FakeElement>(_selector: string): T | null {
      return this.querySelectorAll<T>(_selector)[0] ?? null;
    }

    querySelectorAll<T = FakeElement>(_selector: string): T[] {
      const result: FakeElement[] = [];
      const visit = (node: FakeElement) => {
        for (const child of node.children) {
          if (child.focusable) result.push(child);
          visit(child);
        }
      };
      visit(this);
      return result as unknown as T[];
    }
  }

  class FakeDocument {
    body: FakeElement;
    activeElement: FakeElement | null = null;
    private listeners = new Map<string, Set<(event: KeyboardEvent) => void>>();

    constructor() {
      this.body = new FakeElement(this, "body");
    }

    create(
      tagName: string,
      opts?: { focusable?: boolean; attrs?: Record<string, string> },
    ): FakeElement {
      return new FakeElement(this, tagName, opts);
    }

    addEventListener(type: string, fn: (event: KeyboardEvent) => void): void {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }

    removeEventListener(
      type: string,
      fn: (event: KeyboardEvent) => void,
    ): void {
      this.listeners.get(type)?.delete(fn);
    }

    dispatchKey(
      key: string,
      opts?: { shiftKey?: boolean },
    ): { defaultPrevented: boolean } {
      const event = {
        key,
        shiftKey: opts?.shiftKey ?? false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 0,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const fn of Array.from(this.listeners.get("keydown") ?? [])) {
        fn(event as unknown as KeyboardEvent);
      }
      return event;
    }
  }

  return new FakeDocument();
}

test("RemoteCommandPalette groups options with role=group and aria-labelledby matching section titles", () => {
  const deviceGroups: DeviceGroup[] = [
    {
      runnerId: "runner-1",
      label: "Workstation",
      online: true,
      totalCount: 1,
      workspaces: [
        {
          provider: "codex",
          label: "Codex",
          badgeClass: "codex",
          totalCount: 1,
          workspaces: [
            {
              id: "ws-1",
              label: "agenthub",
              items: [
                {
                  kind: "active",
                  key: "runner-1/prov-1",
                  runnerId: "runner-1",
                  providerSessionId: "prov-1",
                  workspaceId: "ws-1",
                  title: "Refactor Select accessibility",
                  lastActivityAtMs: Date.now(),
                  provider: {
                    type: "codex",
                    name: "Codex",
                    badgeClass: "codex",
                  },
                  sessionKey: "runner-1/hub-1",
                  session: {
                    online: true,
                    control_connected: true,
                    execution_state: "running",
                  },
                },
              ],
            },
          ],
        },
      ],
    },
  ];
  const attention: AttentionEntry[] = [
    {
      sessionKey: "runner-1/hub-2",
      runnerId: "runner-1",
      hubSessionId: "hub-2",
      deviceLabel: "Workstation",
      agentLabel: "Claude Code",
      title: "Approve shell command",
      executionState: "waiting_approval",
      pendingApprovals: 1,
      activityMs: Date.now(),
    },
  ];

  const markup = renderToStaticMarkup(
    createElement(RemoteCommandPalette, {
      open: true,
      allDeviceGroups: deviceGroups,
      attention,
      selectedSessionKey: "runner-1/hub-1",
      isMobile: false,
      sidebarCollapsed: false,
      showDeviceLabel: true,
      onClose: () => {},
      onSelectActiveSession: () => {},
      onResumeCandidate: () => {},
      onAction: () => {},
    }),
  );

  const listboxMatch = markup.match(
    /<div id="([^"]+)" class="remote-palette-results" role="listbox" aria-label="会话与快捷操作结果">/,
  );
  assert.ok(listboxMatch, "expected role=listbox container with id");
  const listboxId = listboxMatch[1]!;

  assert.match(
    markup,
    new RegExp(
      `role="combobox" aria-expanded="true" aria-controls="${listboxId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`,
    ),
  );

  const groupMatches = Array.from(
    markup.matchAll(
      /<div class="remote-palette-section" role="group" aria-labelledby="([^"]+)"><div id="([^"]+)" class="remote-palette-section-title">([^<]+)<\/div>/g,
    ),
  );
  assert.ok(
    groupMatches.length >= 3,
    "expected attention, running, and action groups",
  );
  for (const [, labelledBy, titleId] of groupMatches) {
    assert.equal(labelledBy, titleId);
  }
  assert.doesNotMatch(markup, /class="remote-palette-empty"/);
});

test("Select trigger exposes combobox semantics while closed", () => {
  const markup = renderToStaticMarkup(
    createElement(Select, {
      value: "a",
      label: "模型选择",
      options: [
        { value: "a", label: "Model A" },
        { value: "b", label: "Model B" },
      ],
      onChange: () => {},
    }),
  );
  assert.match(
    markup,
    /role="combobox" aria-expanded="false" aria-haspopup="listbox" aria-label="模型选择"/,
  );
  assert.doesNotMatch(markup, /role="listbox"/);
});

test("Select mobile sheet backdrop is excluded from inert and nested modal preserves parent inert state", () => {
  const doc = createFakeDom();
  const root = doc.body.appendChild(doc.create("div"));
  const settingsDialog = doc.body.appendChild(doc.create("div"));
  const selectTrigger = settingsDialog.appendChild(
    doc.create("button", { focusable: true }),
  );
  const backdrop = doc.body.appendChild(
    doc.create("div", { attrs: { "data-dialog-inert-ignore": "true" } }),
  );
  const mobileSheet = doc.body.appendChild(
    doc.create("div", {
      attrs: { role: "dialog", "aria-modal": "true" },
    }),
  );
  const closeBtn = mobileSheet.appendChild(
    doc.create("button", { focusable: true }),
  );
  const optionBtn = mobileSheet.appendChild(
    doc.create("button", { focusable: true }),
  );

  const cleanupSettings = activateDialogFocus(
    settingsDialog as unknown as HTMLElement,
    { doc: doc as unknown as Document },
  );
  assert.equal(root.inert, true);
  assert.equal(doc.activeElement, selectTrigger);

  const sheetSiblings = collectDialogInertSiblings(
    mobileSheet as unknown as Element,
    doc.body as unknown as Element,
  );
  assert.equal(sheetSiblings.includes(root as unknown as Element), true);
  assert.equal(
    sheetSiblings.includes(settingsDialog as unknown as Element),
    true,
  );
  assert.equal(sheetSiblings.includes(backdrop as unknown as Element), false);

  let sheetEscaped = 0;
  const cleanupSheet = activateDialogFocus(
    mobileSheet as unknown as HTMLElement,
    {
      onEscape: () => {
        sheetEscaped += 1;
      },
      doc: doc as unknown as Document,
    },
  );
  assert.equal(root.inert, true);
  assert.equal(settingsDialog.inert, true);
  assert.equal(backdrop.inert, false);
  assert.equal(doc.activeElement, closeBtn);

  doc.dispatchKey("Tab");
  assert.equal(doc.activeElement, optionBtn);
  doc.dispatchKey("Tab");
  assert.equal(doc.activeElement, closeBtn);
  doc.dispatchKey("Tab", { shiftKey: true });
  assert.equal(doc.activeElement, optionBtn);

  doc.dispatchKey("Escape");
  assert.equal(sheetEscaped, 1);

  cleanupSheet();
  assert.equal(settingsDialog.inert, false);
  assert.equal(root.inert, true);
  assert.equal(doc.activeElement, selectTrigger);

  cleanupSettings();
  assert.equal(root.inert, false);
});
