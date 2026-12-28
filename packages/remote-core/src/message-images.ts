import type {
  ConversationItem,
  MessageImage,
  RemoteAttachment,
} from "./remote-types.js";

const RASTER_IMAGE_MIME_RE = /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/iu;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/u;
const DEHYDRATED_ATTACHMENT_TOKEN_RE = /\[附件:\s*([^\]]+)\]/gu;
const MAX_WIRE_IMAGE_B64 = 262_144;
const MAX_LOCAL_ATTACHMENT_IMAGE_B64 = 8 * 1024 * 1024;

export function isRasterImageMime(mime?: string | null): boolean {
  return typeof mime === "string" && RASTER_IMAGE_MIME_RE.test(mime.trim());
}

export function isRasterImageAttachment(att: RemoteAttachment): boolean {
  return att.encoding === "base64" && isRasterImageMime(att.media_type);
}

function isValidBase64Payload(data: string, maxLen: number): boolean {
  return (
    data.length > 0 &&
    data.length <= maxLen &&
    data.length % 4 === 0 &&
    STRICT_BASE64_RE.test(data)
  );
}

export function parseWireMessageImages(
  raw: unknown,
): MessageImage[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: MessageImage[] = [];
  let remaining = 1_048_576;
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const mime =
      typeof rec.media_type === "string"
        ? rec.media_type.trim()
        : typeof rec.mimeType === "string"
          ? rec.mimeType.trim()
          : "";
    const data = typeof rec.data === "string" ? rec.data.trim() : "";
    if (
      !isRasterImageMime(mime) ||
      !isValidBase64Payload(data, Math.min(remaining, MAX_WIRE_IMAGE_B64))
    ) {
      continue;
    }
    remaining -= data.length;
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name.trim().slice(0, 128)
        : undefined;
    out.push({
      media_type: mime.toLowerCase(),
      data,
      ...(name ? { name } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function extractCommandAttachmentImages(
  attachments?: ReadonlyArray<RemoteAttachment>,
): { images: MessageImage[] | undefined; nonImageLabels: string[] } {
  if (!attachments || attachments.length === 0) {
    return { images: undefined, nonImageLabels: [] };
  }
  const images: MessageImage[] = [];
  const nonImageLabels: string[] = [];
  let remaining = 10 * 1024 * 1024;
  for (const att of attachments) {
    const mime = att.media_type?.trim() ?? "";
    const data = typeof att.data === "string" ? att.data.trim() : "";
    const isBase64Img =
      att.encoding === "base64" &&
      isRasterImageMime(mime) &&
      isValidBase64Payload(
        data,
        Math.min(remaining, MAX_LOCAL_ATTACHMENT_IMAGE_B64),
      );
    if (isBase64Img) {
      remaining -= data.length;
      images.push({
        media_type: mime.toLowerCase(),
        data,
        ...(att.name ? { name: att.name } : {}),
      });
    } else if (att.name) {
      nonImageLabels.push(`[附件: ${att.name}]`);
    }
  }
  return {
    images: images.length > 0 ? images : undefined,
    nonImageLabels,
  };
}

export function imageListFingerprint(
  images?: ReadonlyArray<MessageImage>,
): string {
  if (!images || images.length === 0) return "";
  return images
    .map((img) => {
      const len = img.data.length;
      const head = img.data.slice(0, 16);
      const mid =
        len > 48
          ? img.data.slice(Math.floor(len / 2), Math.floor(len / 2) + 12)
          : "";
      const tail = len > 16 ? img.data.slice(-12) : "";
      return `${img.media_type}:${len}:${head}:${mid}:${tail}`;
    })
    .join("|");
}

export function userMessageDedupKey(
  text: string,
  images?: ReadonlyArray<MessageImage>,
): string {
  const trimmed = text.trim();
  const imgKey = imageListFingerprint(images);
  if (!trimmed && !imgKey) return "";
  return imgKey ? `${trimmed}\u0000img:${imgKey}` : trimmed;
}

export function stripRedundantDehydratedImageLabels(
  text: string,
  images?: ReadonlyArray<MessageImage>,
): string {
  if (!text || !images || images.length === 0) return text;
  const imgNames = new Set(
    images
      .map((img) => img.name?.trim())
      .filter((n): n is string => Boolean(n)),
  );
  if (imgNames.size === 0) return text;
  const lines = text.split("\n");
  const filtered: string[] = [];
  for (const line of lines) {
    let cleaned = line;
    for (const name of imgNames) {
      const token = `[附件: ${name}]`;
      if (cleaned.includes(token)) {
        cleaned = cleaned
          .split(token)
          .map((part) => part.trim())
          .filter(Boolean)
          .join(" ");
      }
    }
    if (cleaned.startsWith("请查看附件：")) {
      const rest = cleaned
        .slice("请查看附件：".length)
        .split("、")
        .map((part) => part.trim())
        .filter((part) => part.length > 0 && !imgNames.has(part));
      cleaned = rest.length > 0 ? `请查看附件：${rest.join("、")}` : "";
    }
    if (cleaned.length > 0) filtered.push(cleaned);
  }
  return filtered.join("\n").trim();
}

export function matchesRecentCommandUserItem(
  lastUser: {
    id: string;
    text: string;
    images?: readonly MessageImage[] | undefined;
  },
  userText: string,
  userImages: readonly MessageImage[] | undefined,
  renderedPromptCmdIds: ReadonlySet<string>,
  hasAssistantAfterLastUser: boolean,
): boolean {
  if (hasAssistantAfterLastUser || !renderedPromptCmdIds.has(lastUser.id)) {
    return false;
  }
  const trimmedUserText = userText.trim();
  if (trimmedUserText.length > 0 && lastUser.text.trim() === trimmedUserText) {
    return true;
  }
  if (userImages && userImages.length > 0) {
    if (!lastUser.images || lastUser.images.length === 0) {
      const a = stripRedundantDehydratedImageLabels(
        lastUser.text,
        userImages,
      ).trim();
      const b = stripRedundantDehydratedImageLabels(
        userText,
        userImages,
      ).trim();
      if (a === b) return true;
    }
    if (
      trimmedUserText.length === 0 &&
      lastUser.text.trim().length === 0 &&
      imageListFingerprint(lastUser.images) === imageListFingerprint(userImages)
    ) {
      return true;
    }
  }
  return false;
}

export interface SnapshotUserDedupState {
  items: ReadonlyArray<ConversationItem>;
  historyItemCount: number;
  historyTurnId?: string | null | undefined;
  claimedSnapshotUserIndices?: Set<number> | undefined;
}

export function formatCommandPromptContent(prompt: {
  text: string;
  attachments?: ReadonlyArray<RemoteAttachment>;
}): { text: string; images: MessageImage[] | undefined } {
  const { images, nonImageLabels } = extractCommandAttachmentImages(
    prompt.attachments,
  );
  const attNames = nonImageLabels.join(" ");
  const text = [attNames, prompt.text]
    .filter((part) => part && part.trim().length > 0)
    .join("\n");
  return { text, images };
}

function extractDehydratedAttachmentLabels(text: string): string[] {
  const labels: string[] = [];
  for (const match of text.matchAll(DEHYDRATED_ATTACHMENT_TOKEN_RE)) {
    const name = match[1]?.trim();
    if (name) labels.push(name);
  }
  if (labels.length > 0) return labels;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("请查看附件：")) continue;
    for (const part of trimmed.slice("请查看附件：".length).split("、")) {
      const name = part.trim();
      if (name) labels.push(name);
    }
  }
  return labels;
}

function matchesDehydratedImageLabels(
  text: string,
  images: ReadonlyArray<MessageImage>,
): boolean {
  const expectedCounts = new Map<string, number>();
  for (const img of images) {
    const name = img.name?.trim();
    if (!name) return false;
    expectedCounts.set(name, (expectedCounts.get(name) ?? 0) + 1);
  }
  if (expectedCounts.size === 0) return false;
  const actualCounts = new Map<string, number>();
  for (const label of extractDehydratedAttachmentLabels(text)) {
    if (expectedCounts.has(label)) {
      actualCounts.set(label, (actualCounts.get(label) ?? 0) + 1);
    }
  }
  if (actualCounts.size !== expectedCounts.size) return false;
  for (const [name, expected] of expectedCounts) {
    if (actualCounts.get(name) !== expected) return false;
  }
  return true;
}

function matchesSnapshotUserItem(
  item: Pick<ConversationItem, "text" | "images">,
  promptText: string,
  promptImages?: ReadonlyArray<MessageImage>,
): boolean {
  const itemKey = userMessageDedupKey(item.text, item.images);
  const promptKey = userMessageDedupKey(promptText, promptImages);
  if (!itemKey || !promptKey) return false;
  if (itemKey === promptKey) return true;
  if (item.images?.length && promptImages?.length) {
    const normalizedItemKey = userMessageDedupKey(
      stripRedundantDehydratedImageLabels(item.text, item.images),
      item.images,
    );
    const normalizedPromptKey = userMessageDedupKey(
      stripRedundantDehydratedImageLabels(promptText, promptImages),
      promptImages,
    );
    if (normalizedItemKey && normalizedItemKey === normalizedPromptKey) {
      return true;
    }
  }
  if (promptImages?.length && !item.images?.length) {
    const a = stripRedundantDehydratedImageLabels(
      item.text,
      promptImages,
    ).trim();
    const b = stripRedundantDehydratedImageLabels(
      promptText,
      promptImages,
    ).trim();
    if (a === b && (a.length > 0 || item.text.trim().length > 0)) {
      return true;
    }
  }
  if (item.images?.length && !promptImages?.length) {
    const a = stripRedundantDehydratedImageLabels(
      item.text,
      item.images,
    ).trim();
    const b = stripRedundantDehydratedImageLabels(
      promptText,
      item.images,
    ).trim();
    if (a === b && matchesDehydratedImageLabels(promptText, item.images)) {
      return true;
    }
  }
  return false;
}

export function findAndClaimSnapshotUser(
  state: SnapshotUserDedupState,
  turnId: string | undefined,
  promptText: string,
  promptImages: ReadonlyArray<MessageImage> | undefined,
  claimedOverride?: Set<number>,
): number {
  if (
    state.historyItemCount <= 0 ||
    !state.historyTurnId ||
    !turnId ||
    state.historyTurnId !== turnId
  ) {
    return -1;
  }
  const claimed = claimedOverride ?? state.claimedSnapshotUserIndices;
  const limit = Math.min(state.historyItemCount, state.items.length);
  for (let i = limit - 1; i >= 0; i--) {
    const item = state.items[i]!;
    if (item.kind !== "user") continue;
    if (claimed?.has(i)) return -1;
    if (!matchesSnapshotUserItem(item, promptText, promptImages)) return -1;
    if (claimedOverride) {
      claimedOverride.add(i);
    } else {
      (state.claimedSnapshotUserIndices ??= new Set()).add(i);
    }
    return i;
  }
  return -1;
}
