export const SIDEBAR_WIDTH_MIN = 180;
export const SIDEBAR_WIDTH_MAX = 520;
export const SIDEBAR_WIDTH_DEFAULT = 280;
export const SIDEBAR_WIDTH_STEP = 16;
export const SIDEBAR_WIDTH_PRESETS = [220, 280, 380] as const;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_WIDTH_DEFAULT;
  return Math.min(
    Math.max(Math.round(width), SIDEBAR_WIDTH_MIN),
    SIDEBAR_WIDTH_MAX,
  );
}

export function nextSidebarWidthForKey(
  currentWidth: number,
  key: string,
): number | null {
  const clamped = clampSidebarWidth(currentWidth);
  switch (key) {
    case "ArrowLeft":
      return clampSidebarWidth(clamped - SIDEBAR_WIDTH_STEP);
    case "ArrowRight":
      return clampSidebarWidth(clamped + SIDEBAR_WIDTH_STEP);
    case "Home":
      return SIDEBAR_WIDTH_MIN;
    case "End":
      return SIDEBAR_WIDTH_MAX;
    case "Enter":
      return SIDEBAR_WIDTH_DEFAULT;
    default:
      return null;
  }
}

export function nextSidebarPresetWidth(currentWidth: number): number {
  const clamped = clampSidebarWidth(currentWidth);
  for (const preset of SIDEBAR_WIDTH_PRESETS) {
    if (preset > clamped) {
      return preset;
    }
  }
  return SIDEBAR_WIDTH_PRESETS[0];
}

export function getSidebarWidthPresetLabel(width: number): string {
  const clamped = clampSidebarWidth(width);
  if (clamped <= SIDEBAR_WIDTH_PRESETS[0]) return "紧凑";
  if (clamped >= SIDEBAR_WIDTH_PRESETS[2]) return "宽屏";
  return "默认";
}
