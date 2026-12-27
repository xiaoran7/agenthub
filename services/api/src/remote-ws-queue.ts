import type { RawData } from "ws";
import { RemoteStoreError, type RemoteIngestFrame } from "./remote-store.js";

export const MAX_WS_QUEUED_FRAMES = 128;
export const MAX_WS_QUEUED_BYTES = 16 * 1024 * 1024;
export const MAX_WS_AUTH_FRAME_BYTES = 4 * 1024 * 1024;
export const MAX_WS_UNAUTH_FRAME_BYTES = 16 * 1024;
export const MAX_WS_DATA_BATCH = 32;

interface QueuedWsMessage {
  serialized: string;
  bytes: number;
  parsed?: Record<string, unknown>;
}

export interface RemoteWsQueueHandlers {
  isClosing: () => boolean;
  isAuthenticated: () => boolean;
  maxDataBatch: () => number;
  onFrameTooLarge: (info: {
    bytes: number;
    queued: number;
    queuedBytes: number;
  }) => void;
  onHandshakeFrame: (frame: Record<string, unknown>) => Promise<void>;
  beforeAuthenticatedWork: () => Promise<boolean>;
  onDataBatch: (frames: readonly RemoteIngestFrame[]) => void;
  onControlFrame: (frame: Record<string, unknown>) => void;
  onError: (error: unknown) => void;
}

export interface RemoteWsMessageQueue {
  enqueue(data: RawData): void;
  clear(): void;
}

function measureRawDataBytes(data: RawData): number {
  if (Buffer.isBuffer(data)) return data.byteLength;
  if (Array.isArray(data)) {
    return data.reduce((sum, part) => sum + part.byteLength, 0);
  }
  return Buffer.byteLength(String(data));
}

function parseEntry(entry: QueuedWsMessage): Record<string, unknown> {
  if (entry.parsed !== undefined) return entry.parsed;
  const parsed = JSON.parse(entry.serialized) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RemoteStoreError("invalid_remote_frame");
  }
  entry.parsed = parsed as Record<string, unknown>;
  return entry.parsed;
}

export function createRemoteWsMessageQueue(
  handlers: RemoteWsQueueHandlers,
): RemoteWsMessageQueue {
  const queue: QueuedWsMessage[] = [];
  let head = 0;
  let queued = 0;
  let queuedBytes = 0;
  let draining = false;

  const compactIfEmpty = (): void => {
    if (head >= queue.length) {
      queue.length = 0;
      head = 0;
    } else if (head >= 32 && head * 2 >= queue.length) {
      queue.splice(0, head);
      head = 0;
    }
  };

  const clear = (): void => {
    queue.length = 0;
    head = 0;
    queued = 0;
    queuedBytes = 0;
  };

  const drain = async (): Promise<void> => {
    try {
      while (!handlers.isClosing() && head < queue.length) {
        if (!handlers.isAuthenticated()) {
          const entry = queue[head]!;
          head += 1;
          compactIfEmpty();
          try {
            const frame = parseEntry(entry);
            await handlers.onHandshakeFrame(frame);
          } finally {
            queued -= 1;
            queuedBytes -= entry.bytes;
          }
          continue;
        }
        if (!(await handlers.beforeAuthenticatedWork())) return;
        if (handlers.isClosing() || head >= queue.length) return;
        const first = queue[head]!;
        let firstFrame: Record<string, unknown>;
        try {
          firstFrame = parseEntry(first);
        } catch (error) {
          head += 1;
          queued -= 1;
          queuedBytes -= first.bytes;
          compactIfEmpty();
          throw error;
        }
        if (firstFrame.type !== "data") {
          head += 1;
          compactIfEmpty();
          try {
            handlers.onControlFrame(firstFrame);
          } finally {
            queued -= 1;
            queuedBytes -= first.bytes;
          }
          continue;
        }
        const firstPayload = firstFrame.payload;
        if (
          typeof firstPayload !== "object" ||
          firstPayload === null ||
          Array.isArray(firstPayload)
        ) {
          head += 1;
          queued -= 1;
          queuedBytes -= first.bytes;
          compactIfEmpty();
          throw new RemoteStoreError("invalid_payload");
        }
        head += 1;
        const batchFrames: RemoteIngestFrame[] = [
          {
            seq: Number(firstFrame.seq),
            payload: firstPayload as Record<string, unknown>,
          },
        ];
        let batchBytes = first.bytes;
        const maxBatch = Math.max(1, handlers.maxDataBatch());
        while (batchFrames.length < maxBatch && head < queue.length) {
          const next = queue[head]!;
          let nextFrame: Record<string, unknown>;
          try {
            nextFrame = parseEntry(next);
          } catch {
            break;
          }
          if (nextFrame.type !== "data") break;
          const nextPayload = nextFrame.payload;
          if (
            typeof nextPayload !== "object" ||
            nextPayload === null ||
            Array.isArray(nextPayload)
          ) {
            break;
          }
          head += 1;
          batchBytes += next.bytes;
          batchFrames.push({
            seq: Number(nextFrame.seq),
            payload: nextPayload as Record<string, unknown>,
          });
        }
        compactIfEmpty();
        try {
          handlers.onDataBatch(batchFrames);
        } finally {
          queued -= batchFrames.length;
          queuedBytes -= batchBytes;
        }
      }
    } catch (error) {
      handlers.onError(error);
    } finally {
      draining = false;
      if (handlers.isClosing()) {
        clear();
      } else if (head < queue.length) {
        draining = true;
        queueMicrotask(() => {
          void drain();
        });
      }
    }
  };

  return {
    enqueue(data: RawData): void {
      if (handlers.isClosing()) return;
      const bytes = measureRawDataBytes(data);
      const maxFrameBytes = handlers.isAuthenticated()
        ? MAX_WS_AUTH_FRAME_BYTES
        : MAX_WS_UNAUTH_FRAME_BYTES;
      if (
        queued + 1 > MAX_WS_QUEUED_FRAMES ||
        queuedBytes + bytes > MAX_WS_QUEUED_BYTES ||
        bytes > maxFrameBytes
      ) {
        handlers.onFrameTooLarge({ bytes, queued, queuedBytes });
        clear();
        return;
      }
      queue.push({ serialized: data.toString("utf8"), bytes });
      queued += 1;
      queuedBytes += bytes;
      if (!draining) {
        draining = true;
        queueMicrotask(() => {
          void drain();
        });
      }
    },
    clear,
  };
}
