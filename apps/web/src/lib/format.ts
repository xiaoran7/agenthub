export function formatClock(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) {
    return "时间未知";
  }
  return new Date(time).toLocaleString("zh-CN", { hour12: false });
}

/** Shortens `dev_<32 hex>` for display without losing the recognizable head. */
export function deviceShortId(deviceId: string): string {
  return deviceId.length <= 14 ? deviceId : `${deviceId.slice(0, 12)}…`;
}
