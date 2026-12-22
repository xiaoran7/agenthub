export function withinUtf8Bytes(
  value: unknown,
  maxBytes: number,
): value is string {
  return (
    typeof value === "string" &&
    value.length <= maxBytes &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

const RASTER_IMAGE_MIME_RE = /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/i;
const STRICT_BASE64_RE =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function isValidMessageImages(
  value: unknown,
  budget?: { remaining: number },
): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 6) return false;
  let totalB64 = 0;
  return value.every((img) => {
    if (!img || typeof img !== "object" || Array.isArray(img)) return false;
    const m = img as Record<string, unknown>;
    const ok =
      Object.keys(m).every(
        (k) => k === "media_type" || k === "data" || k === "name",
      ) &&
      typeof m.media_type === "string" &&
      RASTER_IMAGE_MIME_RE.test(m.media_type) &&
      m.media_type.length <= 64 &&
      typeof m.data === "string" &&
      m.data.length > 0 &&
      m.data.length <= 262_144 &&
      m.data.length % 4 === 0 &&
      STRICT_BASE64_RE.test(m.data) &&
      (m.name === undefined ||
        (typeof m.name === "string" && m.name.length <= 128));
    if (!ok) return false;
    const len = (m.data as string).length;
    totalB64 += len;
    if (totalB64 > 1_048_576) return false;
    if (
      budget &&
      (len > budget.remaining || ((budget.remaining -= len), false))
    )
      return false;
    return true;
  });
}
