import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isRasterImageMime } from "@xiaoran7/agenthub-remote-core/fold";
import { useDialogFocus } from "../lib/dialog-focus";
import type { MessageImage } from "../lib/remote-types";

export function RemoteMessageImages({
  images,
}: {
  images?: readonly MessageImage[] | undefined;
}) {
  const validImages = useMemo(
    () =>
      (images ?? []).filter(
        (img) => isRasterImageMime(img.media_type) && img.data.length > 0,
      ),
    [images],
  );
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [failedKeys, setFailedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const lightboxRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (activeIndex !== null && activeIndex >= validImages.length) {
      setActiveIndex(null);
    }
  }, [activeIndex, validImages.length]);

  const active =
    activeIndex !== null && activeIndex >= 0 && activeIndex < validImages.length
      ? validImages[activeIndex]
      : null;

  useDialogFocus(Boolean(active), lightboxRef, {
    initialFocusRef: closeBtnRef,
  });

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setActiveIndex(null);
      } else if (event.key === "ArrowLeft" && validImages.length > 1) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setActiveIndex((prev) =>
          prev === null
            ? null
            : (prev - 1 + validImages.length) % validImages.length,
        );
      } else if (event.key === "ArrowRight" && validImages.length > 1) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        setActiveIndex((prev) =>
          prev === null ? null : (prev + 1) % validImages.length,
        );
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, validImages.length]);

  if (validImages.length === 0) return null;

  return (
    <>
      <div
        className={`remote-msg-images${validImages.length === 1 ? " is-single" : " is-grid"}`}
        role="group"
        aria-label="消息图片"
      >
        {validImages.map((img, idx) => {
          const itemKey = `${idx}-${img.name ?? img.media_type}-${img.data.length}`;
          const src = `data:${img.media_type};base64,${img.data}`;
          const label = img.name || `图片 ${idx + 1}`;
          const failed = failedKeys.has(itemKey);
          return (
            <button
              key={itemKey}
              type="button"
              className="remote-msg-image-btn"
              onClick={() => {
                if (!failed) setActiveIndex(idx);
              }}
              disabled={failed}
              title={
                failed ? `图片加载失败：${label}` : `点击查看大图：${label}`
              }
              aria-label={
                failed ? `图片加载失败：${label}` : `查看大图：${label}`
              }
            >
              {failed ? (
                <span className="remote-msg-image-fallback">{label}</span>
              ) : (
                <img
                  src={src}
                  alt={label}
                  loading="lazy"
                  decoding="async"
                  className="remote-msg-image-thumb"
                  onError={() =>
                    setFailedKeys((prev) => {
                      const next = new Set(prev);
                      next.add(itemKey);
                      return next;
                    })
                  }
                />
              )}
            </button>
          );
        })}
      </div>

      {active &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={lightboxRef}
            className="remote-image-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={active.name || "图片预览"}
            onClick={() => setActiveIndex(null)}
          >
            <div
              className="remote-image-lightbox-toolbar"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="remote-image-lightbox-title">
                {active.name || "图片预览"}
                {validImages.length > 1
                  ? `（${(activeIndex ?? 0) + 1} / ${validImages.length}）`
                  : ""}
              </span>
              <button
                ref={closeBtnRef}
                type="button"
                className="remote-image-lightbox-close"
                onClick={() => setActiveIndex(null)}
                aria-label="关闭预览"
              >
                ×
              </button>
            </div>
            <img
              src={`data:${active.media_type};base64,${active.data}`}
              alt={active.name || "图片预览"}
              className="remote-image-lightbox-img"
              onClick={(e) => e.stopPropagation()}
            />
            {validImages.length > 1 && (
              <div
                className="remote-image-lightbox-nav"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  onClick={() =>
                    setActiveIndex(
                      ((activeIndex ?? 0) - 1 + validImages.length) %
                        validImages.length,
                    )
                  }
                  aria-label="上一张"
                >
                  ‹ 上一张
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setActiveIndex(
                      ((activeIndex ?? 0) + 1) % validImages.length,
                    )
                  }
                  aria-label="下一张"
                >
                  下一张 ›
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
