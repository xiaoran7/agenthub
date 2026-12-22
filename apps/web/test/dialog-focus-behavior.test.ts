import assert from "node:assert/strict";
import test from "node:test";

import {
  activateDialogFocus,
  collectDialogInertSiblings,
  nextDialogFocusIndex,
} from "../src/lib/dialog-focus";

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
    opts?: {
      focusable?: boolean;
      inert?: boolean;
      attrs?: Record<string, string>;
    },
  ) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
    this.focusable = opts?.focusable ?? false;
    this.inert = opts?.inert ?? false;
    if (this.focusable) {
      this.offsetParent = this;
    }
    if (opts?.attrs) {
      for (const [k, v] of Object.entries(opts.attrs)) {
        this.attrs.set(k, v);
      }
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
    const all = this.querySelectorAll<T>(_selector);
    return all[0] ?? null;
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
    opts?: {
      focusable?: boolean;
      inert?: boolean;
      attrs?: Record<string, string>;
    },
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

  removeEventListener(type: string, fn: (event: KeyboardEvent) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchKey(
    key: string,
    opts?: {
      shiftKey?: boolean;
      defaultPrevented?: boolean;
      isComposing?: boolean;
      keyCode?: number;
    },
  ): { defaultPrevented: boolean } {
    const event = {
      key,
      shiftKey: opts?.shiftKey ?? false,
      defaultPrevented: opts?.defaultPrevented ?? false,
      isComposing: opts?.isComposing ?? false,
      keyCode: opts?.keyCode ?? 0,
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

test("nextDialogFocusIndex wraps forward, backward, and direction-aware edges", () => {
  assert.equal(nextDialogFocusIndex(0, 3, false), 1);
  assert.equal(nextDialogFocusIndex(2, 3, false), 0);
  assert.equal(nextDialogFocusIndex(0, 3, true), 2);
  assert.equal(nextDialogFocusIndex(2, 3, true), 1);
  assert.equal(nextDialogFocusIndex(-1, 3, false), 0);
  assert.equal(nextDialogFocusIndex(-1, 3, true), 2);
  assert.equal(nextDialogFocusIndex(-1, 0, false), -1);
});

test("collectDialogInertSiblings handles portaled dialogs and skips script/link/style", () => {
  const doc = new FakeDocument();
  const root = doc.body.appendChild(doc.create("div"));
  const script = doc.body.appendChild(doc.create("script"));
  const link = doc.body.appendChild(doc.create("link"));
  const portalDialog = doc.body.appendChild(doc.create("div"));

  const siblings = collectDialogInertSiblings(
    portalDialog as unknown as Element,
    doc.body as unknown as Element,
  );
  assert.deepEqual(siblings, [root]);
  assert.equal(siblings.includes(script as unknown as Element), false);
  assert.equal(siblings.includes(link as unknown as Element), false);
});

test("collectDialogInertSiblings traverses ancestors for non-portaled dialogs and skips inert-ignored backdrops", () => {
  const doc = new FakeDocument();
  const root = doc.body.appendChild(doc.create("div"));
  const siblingPortal = doc.body.appendChild(doc.create("div"));
  const consoleEl = root.appendChild(doc.create("div"));
  const backdrop = consoleEl.appendChild(
    doc.create("div", { attrs: { "data-dialog-inert-ignore": "true" } }),
  );
  const drawer = consoleEl.appendChild(doc.create("aside"));
  const main = consoleEl.appendChild(doc.create("main"));

  const siblings = collectDialogInertSiblings(
    drawer as unknown as Element,
    doc.body as unknown as Element,
  );
  assert.deepEqual(siblings, [main, siblingPortal]);
  assert.equal(siblings.includes(backdrop as unknown as Element), false);
});

test("activateDialogFocus preserves pre-existing external inert state on siblings (e.g. hidden mobile drawer)", () => {
  const doc = new FakeDocument();
  const root = doc.body.appendChild(doc.create("div"));
  const consoleEl = root.appendChild(doc.create("div"));
  const closedMobileDrawer = consoleEl.appendChild(
    doc.create("aside", { inert: true, attrs: { "aria-hidden": "true" } }),
  );
  const main = consoleEl.appendChild(doc.create("main"));
  const insightsPanel = consoleEl.appendChild(doc.create("div"));
  insightsPanel.appendChild(doc.create("button", { focusable: true }));
  const nestedDialog = insightsPanel.appendChild(doc.create("div"));
  nestedDialog.appendChild(doc.create("button", { focusable: true }));

  const cleanupOuter = activateDialogFocus(
    insightsPanel as unknown as HTMLElement,
    { doc: doc as unknown as Document },
  );
  assert.equal(closedMobileDrawer.inert, true);
  assert.equal(main.inert, true);

  const cleanupInner = activateDialogFocus(
    nestedDialog as unknown as HTMLElement,
    { doc: doc as unknown as Document },
  );
  assert.equal(closedMobileDrawer.inert, true);
  assert.equal(main.inert, true);

  cleanupInner();
  assert.equal(closedMobileDrawer.inert, true);
  assert.equal(main.inert, true);

  cleanupOuter();
  // Main is restored, but the externally inert mobile drawer MUST remain inert
  assert.equal(main.inert, false);
  assert.equal(closedMobileDrawer.inert, true);
});

test("activateDialogFocus ignores Escape and Tab during IME composition", () => {
  const doc = new FakeDocument();
  const dialog = doc.body.appendChild(doc.create("div"));
  const input = dialog.appendChild(doc.create("input", { focusable: true }));
  const closeBtn = dialog.appendChild(
    doc.create("button", { focusable: true }),
  );

  let escapeCount = 0;
  const cleanup = activateDialogFocus(dialog as unknown as HTMLElement, {
    onEscape: () => {
      escapeCount += 1;
    },
    doc: doc as unknown as Document,
  });

  assert.equal(doc.activeElement, input);

  // Escape with isComposing: true must be ignored
  const imeEsc1 = doc.dispatchKey("Escape", { isComposing: true });
  assert.equal(imeEsc1.defaultPrevented, false);
  assert.equal(escapeCount, 0);

  // Escape with keyCode: 229 (Safari/WebKit IME) must be ignored
  const imeEsc2 = doc.dispatchKey("Escape", { keyCode: 229 });
  assert.equal(imeEsc2.defaultPrevented, false);
  assert.equal(escapeCount, 0);

  // Tab during IME composition must not hijack focus
  const imeTab = doc.dispatchKey("Tab", { isComposing: true });
  assert.equal(imeTab.defaultPrevented, false);
  assert.equal(doc.activeElement, input);
  assert.notEqual(doc.activeElement, closeBtn);

  // Normal Escape still works
  const normalEsc = doc.dispatchKey("Escape");
  assert.equal(normalEsc.defaultPrevented, true);
  assert.equal(escapeCount, 1);

  cleanup();
});

test("activateDialogFocus traps Tab even when focus starts outside, invokes onEscape, and restores focus", () => {
  const doc = new FakeDocument();
  const root = doc.body.appendChild(doc.create("div"));
  const consoleEl = root.appendChild(doc.create("div"));
  const main = consoleEl.appendChild(doc.create("main"));
  const triggerBtn = main.appendChild(
    doc.create("button", { focusable: true }),
  );
  const dialog = consoleEl.appendChild(doc.create("div"));
  const firstBtn = dialog.appendChild(
    doc.create("button", { focusable: true }),
  );
  const lastBtn = dialog.appendChild(doc.create("button", { focusable: true }));

  triggerBtn.focus();
  let escapeCount = 0;
  const cleanup = activateDialogFocus(dialog as unknown as HTMLElement, {
    onEscape: () => {
      escapeCount += 1;
    },
    doc: doc as unknown as Document,
  });

  assert.equal(doc.activeElement, firstBtn);
  assert.equal(main.inert, true);

  lastBtn.focus();
  const fwd = doc.dispatchKey("Tab");
  assert.equal(fwd.defaultPrevented, true);
  assert.equal(doc.activeElement, firstBtn);

  const bwd = doc.dispatchKey("Tab", { shiftKey: true });
  assert.equal(bwd.defaultPrevented, true);
  assert.equal(doc.activeElement, lastBtn);

  doc.activeElement = doc.body;
  doc.dispatchKey("Tab");
  assert.equal(doc.activeElement, firstBtn);

  doc.activeElement = doc.body;
  doc.dispatchKey("Tab", { shiftKey: true });
  assert.equal(doc.activeElement, lastBtn);

  doc.dispatchKey("Escape", { defaultPrevented: true });
  assert.equal(escapeCount, 0);

  const esc = doc.dispatchKey("Escape");
  assert.equal(esc.defaultPrevented, true);
  assert.equal(escapeCount, 1);

  cleanup();
  assert.equal(main.inert, false);
  assert.equal(doc.activeElement, triggerBtn);
});

test("nested dialogs reference-count inert on shared siblings and route Escape only to topmost dialog", () => {
  const doc = new FakeDocument();
  const root = doc.body.appendChild(doc.create("div"));
  const outerTrigger = root.appendChild(
    doc.create("button", { focusable: true }),
  );
  const settingsDialog = doc.body.appendChild(doc.create("div"));
  const settingsHeader = settingsDialog.appendChild(doc.create("header"));
  const openSheetBtn = settingsHeader.appendChild(
    doc.create("button", { focusable: true }),
  );
  const sheetBackdrop = settingsDialog.appendChild(doc.create("div"));
  const sheetDialog = sheetBackdrop.appendChild(doc.create("div"));
  const sheetCloseBtn = sheetDialog.appendChild(
    doc.create("button", { focusable: true }),
  );

  outerTrigger.focus();
  let outerEscapes = 0;
  let innerEscapes = 0;

  const cleanupOuter = activateDialogFocus(
    settingsDialog as unknown as HTMLElement,
    {
      onEscape: () => {
        outerEscapes += 1;
      },
      doc: doc as unknown as Document,
    },
  );

  assert.equal(root.inert, true);
  assert.equal(settingsHeader.inert, false);
  assert.equal(doc.activeElement, openSheetBtn);

  const cleanupInner = activateDialogFocus(
    sheetDialog as unknown as HTMLElement,
    {
      onEscape: () => {
        innerEscapes += 1;
      },
      doc: doc as unknown as Document,
    },
  );

  assert.equal(root.inert, true);
  assert.equal(settingsHeader.inert, true);
  assert.equal(sheetBackdrop.inert, false);
  assert.equal(doc.activeElement, sheetCloseBtn);

  doc.dispatchKey("Escape");
  assert.equal(innerEscapes, 1);
  assert.equal(outerEscapes, 0);

  cleanupInner();
  assert.equal(settingsHeader.inert, false);
  assert.equal(root.inert, true);
  assert.equal(doc.activeElement, openSheetBtn);

  doc.dispatchKey("Escape");
  assert.equal(outerEscapes, 1);

  cleanupOuter();
  assert.equal(root.inert, false);
  assert.equal(doc.activeElement, outerTrigger);
});
