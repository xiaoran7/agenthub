import type { AttentionEntry } from "../lib/session-tree";

interface MobileAttentionBannerProps {
  entries: AttentionEntry[];
  selectedSessionKey: string;
  onOpenSingle: (entry: AttentionEntry) => void;
  onOpenDrawer: () => void;
}

export function MobileAttentionBanner({
  entries,
  selectedSessionKey,
  onOpenSingle,
  onOpenDrawer,
}: MobileAttentionBannerProps) {
  const others = entries.filter(
    (entry) => entry.sessionKey !== selectedSessionKey,
  );
  if (others.length === 0) return null;

  const first = others[0]!;
  const single = others.length === 1;

  return (
    <div
      className="remote-mobile-attention-strip"
      role="region"
      aria-label="跨设备待处理提醒"
    >
      <span className="remote-mobile-attention-dot" aria-hidden="true" />
      <span className="remote-mobile-attention-text">
        {single
          ? `${first.deviceLabel} · ${first.title} 等待你处理`
          : `有 ${others.length} 个会话正在等待授权或输入`}
      </span>
      <button
        type="button"
        className="remote-mobile-attention-btn"
        onClick={() => (single ? onOpenSingle(first) : onOpenDrawer())}
      >
        {single ? "前往处理" : "查看列表"}
      </button>
    </div>
  );
}
