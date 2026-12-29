export type GlobalShortcutId =
  "commandPalette" | "sidebarSearch" | "findInSession" | "toggleSidebar";

export interface GlobalShortcutSpec {
  readonly id: GlobalShortcutId;
  readonly key: string;
  readonly mod: boolean;
  readonly shift: boolean;
  readonly label: string;
}

export const GLOBAL_SHORTCUTS: Readonly<
  Record<GlobalShortcutId, GlobalShortcutSpec>
> = {
  commandPalette: {
    id: "commandPalette",
    key: "k",
    mod: true,
    shift: false,
    label: "Ctrl+K",
  },
  sidebarSearch: {
    id: "sidebarSearch",
    key: "f",
    mod: true,
    shift: true,
    label: "Ctrl+Shift+F",
  },
  findInSession: {
    id: "findInSession",
    key: "f",
    mod: true,
    shift: false,
    label: "Ctrl+F",
  },
  toggleSidebar: {
    id: "toggleSidebar",
    key: "b",
    mod: true,
    shift: false,
    label: "Ctrl+B",
  },
};

export const GLOBAL_SHORTCUT_LIST: readonly GlobalShortcutSpec[] =
  Object.values(GLOBAL_SHORTCUTS);

export interface ShortcutKeyEventLike {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export function matchGlobalShortcut(
  event: ShortcutKeyEventLike,
): GlobalShortcutId | null {
  if (event.altKey) return null;
  const hasMod = Boolean(event.ctrlKey || event.metaKey);
  const key = event.key.toLowerCase();
  for (const spec of GLOBAL_SHORTCUT_LIST) {
    if (
      spec.mod === hasMod &&
      spec.shift === Boolean(event.shiftKey) &&
      spec.key === key
    ) {
      return spec.id;
    }
  }
  return null;
}

export function formatShortcutTooltip(
  label: string,
  shortcutId: GlobalShortcutId,
): string {
  return `${label} (${GLOBAL_SHORTCUTS[shortcutId].label})`;
}
