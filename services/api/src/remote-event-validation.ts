import {
  isValidAgentType,
  parseRemoteBinding,
  parseRemotePendingApproval,
  parseRemotePendingQuestion,
  validateRemoteModelsPayload,
  type RemoteBinding,
} from "@agent-pulse/contracts";

export class RemoteStoreError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export const MAX_REMOTE_EVENT_TEXT_BYTES = 512 * 1024;
export const MAX_REMOTE_HISTORY_SNAPSHOT_BYTES = 4 * 1024 * 1024;

function withinUtf8Bytes(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === "string" &&
    value.length <= maxBytes &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

const RASTER_IMAGE_MIME_RE = /^image\/(?:png|jpe?g|gif|webp|bmp|avif)$/i;
const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function isValidMessageImages(value: unknown, budget?: { remaining: number }): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > 6) return false;
  let totalB64 = 0;
  return value.every((img) => {
    if (!img || typeof img !== "object" || Array.isArray(img)) return false;
    const m = img as Record<string, unknown>;
    const ok =
      Object.keys(m).every((k) => k === "media_type" || k === "data" || k === "name") &&
      typeof m.media_type === "string" && RASTER_IMAGE_MIME_RE.test(m.media_type) && m.media_type.length <= 64 &&
      typeof m.data === "string" && m.data.length > 0 && m.data.length <= 262_144 &&
      m.data.length % 4 === 0 && STRICT_BASE64_RE.test(m.data) &&
      (m.name === undefined || (typeof m.name === "string" && m.name.length <= 128));
    if (!ok) return false;
    const len = (m.data as string).length;
    totalB64 += len;
    if (totalB64 > 1_048_576) return false;
    if (budget && (len > budget.remaining || ((budget.remaining -= len), false))) return false;
    return true;
  });
}

export function requireOnlyKeys(
  value: Record<string, unknown>,
  keys: string[],
  code: string,
): void {
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new RemoteStoreError(code);
}

export function isSameProviderRebind(previous: unknown, next: unknown): boolean {
  if (typeof previous !== "string" || typeof next !== "string") return false;
  for (const prefix of ["claude_", "antigravity_", "deepseek_", "zcode_", "gemini_", "grok_", "sess_", "acp_"]) {
    if (previous.startsWith(prefix) && next.startsWith(prefix)) return true;
  }
  const prevMatch = /^([a-z][a-z0-9_-]{1,47}_)[^_]+$/u.exec(previous);
  const nextMatch = /^([a-z][a-z0-9_-]{1,47}_)[^_]+$/u.exec(next);
  return Boolean(prevMatch && nextMatch && prevMatch[1] === nextMatch[1]);
}

export function validateRemoteEventFields(event: Record<string, unknown>): void {
  for (const key of ["event_id", "host_generation", "kind"])
    if (typeof event[key] !== "string" || !(event[key] as string).trim() || (event[key] as string).length > 256)
      throw new RemoteStoreError("invalid_event");
  for (const key of ["hub_session_id", "provider_session_id", "approval_id", "question_id"])
    if (
      event[key] !== null &&
      event[key] !== undefined &&
      (typeof event[key] !== "string" ||
        !(event[key] as string).trim() ||
        (event[key] as string).length > 256)
    )
      throw new RemoteStoreError("invalid_event");
  if (event.binding !== null && event.binding !== undefined) {
    try {
      const binding = parseRemoteBinding(event.binding);
      if (
        binding.provider_session_id !== event.provider_session_id &&
        isSameProviderRebind(
          event.provider_session_id,
          binding.provider_session_id,
        )
      ) {
        event.provider_session_id = binding.provider_session_id;
      }
      if (
        binding.host_generation !== event.host_generation ||
        binding.hub_session_id !== event.hub_session_id ||
        binding.provider_session_id !== event.provider_session_id
      )
        throw new RemoteStoreError("binding_conflict");
    } catch (error) {
      if (error instanceof RemoteStoreError) throw error;
      throw new RemoteStoreError("invalid_event");
    }
  }
}

export function validateRemoteApprovalEvent(
  event: Record<string, unknown>,
): void {
  if ("raw" in event) throw new RemoteStoreError("unsafe_approval_event");
  if (
    typeof event.event_id !== "string" ||
    !event.event_id ||
    event.event_id.length > 128 ||
    typeof event.host_generation !== "string" ||
    !event.host_generation ||
    event.host_generation.length > 128 ||
    typeof event.hub_session_id !== "string" ||
    !event.hub_session_id ||
    event.hub_session_id.length > 128 ||
    typeof event.approval_id !== "string" ||
    !/^approval-[0-9a-f]{64}$/u.test(event.approval_id)
  )
    throw new RemoteStoreError("invalid_approval_event");
  if (event.kind === "approval_requested") {
    let approval;
    try {
      approval = parseRemotePendingApproval(event.approval);
    } catch {
      throw new RemoteStoreError("invalid_approval_event");
    }
    if (
      approval.approval_id !== event.approval_id ||
      approval.hub_session_id !== event.hub_session_id ||
      approval.host_generation !== event.host_generation
    )
      throw new RemoteStoreError("invalid_approval_event");
  } else if (event.approval !== undefined) {
    throw new RemoteStoreError("invalid_approval_event");
  }
}

export function validateRemoteQuestionEvent(
  event: Record<string, unknown>,
): void {
  if ("raw" in event) throw new RemoteStoreError("unsafe_question_event");
  if (
    typeof event.event_id !== "string" ||
    !event.event_id ||
    event.event_id.length > 128 ||
    typeof event.host_generation !== "string" ||
    !event.host_generation ||
    event.host_generation.length > 128 ||
    typeof event.hub_session_id !== "string" ||
    !event.hub_session_id ||
    event.hub_session_id.length > 128 ||
    typeof event.question_id !== "string" ||
    !/^[A-Za-z0-9._:-]{1,128}$/u.test(event.question_id)
  ) {
    throw new RemoteStoreError("invalid_question_event");
  }
  if (event.kind === "question_requested") {
    let question;
    try {
      question = parseRemotePendingQuestion(event.question);
    } catch {
      throw new RemoteStoreError("invalid_question_event");
    }
    if (
      question.question_id !== event.question_id ||
      question.hub_session_id !== event.hub_session_id ||
      question.host_generation !== event.host_generation
    ) {
      throw new RemoteStoreError("invalid_question_event");
    }
  } else if (event.question !== undefined) {
    throw new RemoteStoreError("invalid_question_event");
  }
}

export function validateRemoteMetaFrame(
  payload: Record<string, unknown>,
): void {
  if (payload.type === "plugin_status") {
    requireOnlyKeys(
      payload,
      ["type", "plugin_id", "runtime_status", "error"],
      "invalid_content_type",
    );
    if (
      !isValidAgentType(payload.plugin_id) ||
      (payload.runtime_status !== undefined &&
        ![
          "idle",
          "ready",
          "running",
          "downloading",
          "error",
          "disabled",
        ].includes(payload.runtime_status as string)) ||
      (payload.error !== undefined &&
        payload.error !== null &&
        (typeof payload.error !== "string" || payload.error.length > 2048))
    ) {
      throw new RemoteStoreError("invalid_plugin_status");
    }
    return;
  }
  if (payload.type === "host_lost") {
    requireOnlyKeys(
      payload,
      ["type", "code", "host_generation", "reason"],
      "invalid_content_type",
    );
    if (
      (payload.code !== undefined &&
        (typeof payload.code !== "string" || payload.code.length > 128)) ||
      (payload.host_generation !== undefined &&
        (typeof payload.host_generation !== "string" ||
          payload.host_generation.length > 128)) ||
      (payload.reason !== undefined &&
        payload.reason !== null &&
        (typeof payload.reason !== "string" || payload.reason.length > 2048))
    ) {
      throw new RemoteStoreError("invalid_content_type");
    }
    return;
  }
  if (payload.type === "models") {
    requireOnlyKeys(
      payload,
      ["type", "models", "host_generation"],
      "invalid_content_type",
    );
    if (
      payload.host_generation !== undefined &&
      (typeof payload.host_generation !== "string" ||
        payload.host_generation.length > 128)
    ) {
      throw new RemoteStoreError("invalid_content_type");
    }
    try {
      validateRemoteModelsPayload(payload.models);
    } catch {
      throw new RemoteStoreError("invalid_models");
    }
    return;
  }
  throw new RemoteStoreError("invalid_content_type");
}

export function validateRemoteEventRaw(
  event: Record<string, unknown>,
  skipRawValidation: boolean,
): void {
  if (skipRawValidation) return;
  if (event.raw === undefined) return;
  if (!event.raw || typeof event.raw !== "object" || Array.isArray(event.raw))
    throw new RemoteStoreError("unsafe_provider_event");
  const raw = event.raw as Record<string, unknown>;
  if (Object.keys(raw).some((key) => key !== "params"))
    throw new RemoteStoreError("unsafe_provider_event");
  if (
    !raw.params ||
    typeof raw.params !== "object" ||
    Array.isArray(raw.params)
  )
    throw new RemoteStoreError("unsafe_provider_event");
  const params = raw.params as Record<string, unknown>;
  const only = (keys: string[]): boolean =>
    Object.keys(params).every((key) => keys.includes(key));
  const kind = event.kind;
  if (kind === "turn/started" || kind === "turn/completed") {
    const turn = params.turn;
    if (
      !only(["turn"]) ||
      !turn ||
      typeof turn !== "object" ||
      Array.isArray(turn)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    const typedTurn = turn as Record<string, unknown>;
    const allowedTurnKeys =
      kind === "turn/completed" ? ["id", "status", "error"] : ["id"];
    if (
      Object.keys(typedTurn).some((key) => !allowedTurnKeys.includes(key)) ||
      typeof typedTurn.id !== "string" ||
      typedTurn.id.length > 256 ||
      (typedTurn.status !== undefined &&
        typedTurn.status !== null &&
        (typeof typedTurn.status !== "string" ||
          typedTurn.status.length > 256)) ||
      (typedTurn.error !== undefined &&
        typedTurn.error !== null &&
        (typeof typedTurn.error !== "string" || typedTurn.error.length > 4096))
    )
      throw new RemoteStoreError("unsafe_provider_event");
    return;
  }
  if (kind === "error") {
    const error = params.error;
    if (
      !only(["error", "turnId", "willRetry"]) ||
      !error ||
      typeof error !== "object" ||
      Array.isArray(error) ||
      (params.turnId !== undefined &&
        params.turnId !== null &&
        (typeof params.turnId !== "string" || params.turnId.length > 256)) ||
      (params.willRetry !== undefined && typeof params.willRetry !== "boolean")
    )
      throw new RemoteStoreError("unsafe_provider_event");
    const typedError = error as Record<string, unknown>;
    const validCodexErrorInfo = (info: unknown, depth = 0): boolean => {
      if (info === undefined || info === null) return true;
      if (typeof info === "string") return info.length <= 2048;
      if (typeof info === "number") return Number.isFinite(info);
      if (typeof info === "boolean") return true;
      if (depth >= 4 || typeof info !== "object") return false;
      if (Array.isArray(info)) {
        return (
          info.length <= 32 &&
          info.every((item) => validCodexErrorInfo(item, depth + 1))
        );
      }
      const entries = Object.entries(info as Record<string, unknown>);
      return (
        entries.length <= 32 &&
        entries.every(
          ([k, v]) => k.length <= 128 && validCodexErrorInfo(v, depth + 1),
        )
      );
    };
    if (
      Object.keys(typedError).some(
        (key) => !["message", "codexErrorInfo", "type"].includes(key),
      ) ||
      (typedError.message !== undefined &&
        typedError.message !== null &&
        (typeof typedError.message !== "string" ||
          typedError.message.length > 4096)) ||
      (typedError.type !== undefined &&
        typedError.type !== null &&
        (typeof typedError.type !== "string" ||
          typedError.type.length > 256)) ||
      !validCodexErrorInfo(typedError.codexErrorInfo)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    return;
  }
  if (
    kind === "item/agentMessage/delta" ||
    kind === "item/reasoning/delta" ||
    kind === "item/reasoning/textDelta" ||
    kind === "item/reasoning/summaryTextDelta" ||
    kind === "item/commandExecution/outputDelta" ||
    kind === "item/fileChange/outputDelta"
  ) {
    if (
      !only(["itemId", "delta", "turnId"]) ||
      typeof params.itemId !== "string" ||
      params.itemId.length === 0 ||
      params.itemId.length > 256 ||
      (params.turnId !== undefined &&
        params.turnId !== null &&
        (typeof params.turnId !== "string" || params.turnId.length > 256)) ||
      !withinUtf8Bytes(params.delta, MAX_REMOTE_EVENT_TEXT_BYTES)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    return;
  }
  if (kind === "turn/plan/updated") {
    const plan = params.plan;
    if (!only(["plan"]) || !Array.isArray(plan) || plan.length > 64)
      throw new RemoteStoreError("unsafe_provider_event");
    for (const entry of plan) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        throw new RemoteStoreError("unsafe_provider_event");
      const rec = entry as Record<string, unknown>;
      if (
        Object.keys(rec).some((k) => !["step", "status"].includes(k)) ||
        typeof rec.step !== "string" ||
        rec.step.length === 0 ||
        rec.step.length > 1024 ||
        typeof rec.status !== "string" ||
        rec.status.length === 0 ||
        rec.status.length > 64
      )
        throw new RemoteStoreError("unsafe_provider_event");
    }
    return;
  }
  if (kind === "thread/tokenUsage/updated") {
    const usage = params.tokenUsage;
    if (
      !only(["tokenUsage"]) ||
      !usage ||
      typeof usage !== "object" ||
      Array.isArray(usage)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    const typed = usage as Record<string, unknown>;
    const isCount = (value: unknown) =>
      value === undefined ||
      (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
    if (
      Object.keys(typed).some((key) => !["used", "window"].includes(key)) ||
      typeof typed.used !== "number" ||
      !Number.isSafeInteger(typed.used) ||
      typed.used < 0 ||
      !isCount(typed.window)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    return;
  }
  if (kind === "history/snapshot") {
    if (
      !only(["items", "truncated"]) ||
      (params.truncated !== undefined &&
        typeof params.truncated !== "boolean") ||
      !Array.isArray(params.items) ||
      params.items.length > 2000 ||
      Buffer.byteLength(JSON.stringify(raw), "utf8") >
        MAX_REMOTE_HISTORY_SNAPSHOT_BYTES
    )
      throw new RemoteStoreError("unsafe_provider_event");
    const historyImageBudget = { remaining: 1_200_000 };
    for (const item of params.items) {
      if (!item || typeof item !== "object" || Array.isArray(item))
        throw new RemoteStoreError("unsafe_provider_event");
      const entry = item as Record<string, unknown>;
      if (
        Object.keys(entry).some(
          (k) =>
            !["role", "kind", "label", "status", "text", "background", "images"].includes(
              k,
            ),
        ) ||
        (entry.role !== undefined &&
          (typeof entry.role !== "string" || entry.role.length > 64)) ||
        (entry.kind !== undefined &&
          (typeof entry.kind !== "string" || entry.kind.length > 64)) ||
        (entry.text !== undefined &&
          !withinUtf8Bytes(entry.text, MAX_REMOTE_EVENT_TEXT_BYTES)) ||
        (entry.label !== undefined &&
          (typeof entry.label !== "string" || entry.label.length > 1024)) ||
        (entry.status !== undefined &&
          (typeof entry.status !== "string" || entry.status.length > 128)) ||
        (entry.background !== undefined &&
          typeof entry.background !== "boolean") ||
        !isValidMessageImages(entry.images, historyImageBudget)
      )
        throw new RemoteStoreError("unsafe_provider_event");
    }
    return;
  }
  if (kind === "item/started") {
    const item = params.item;
    if (
      !only(["item"]) ||
      !item ||
      typeof item !== "object" ||
      Array.isArray(item)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    const typed = item as Record<string, unknown>;
    const itemKeys = Object.keys(typed);
    const optStr = (value: unknown, maxLen: number): boolean =>
      value === undefined ||
      value === null ||
      (typeof value === "string" && value.length <= maxLen);
    const optBool = (value: unknown): boolean =>
      value === undefined || value === null || typeof value === "boolean";
    if (
      typeof typed.id !== "string" ||
      typed.id.length === 0 ||
      typed.id.length > 256 ||
      itemKeys.some(
        (key) =>
          ![
            "id",
            "type",
            "command",
            "commandLine",
            "input",
            "toolName",
            "tool",
            "server",
            "name",
            "path",
            "description",
            "background",
            "output",
            "status",
            "text",
          ].includes(key),
      ) ||
      ![
        "commandExecution",
        "fileChange",
        "reasoning",
        "thinking",
        "agentMessage",
        "userMessage",
        "mcpToolCall",
        "toolCall",
      ].includes(typed.type as string) ||
      !optStr(typed.command, 4096) ||
      !optStr(typed.commandLine, 4096) ||
      !optStr(typed.input, 4096) ||
      !optStr(typed.toolName, 256) ||
      !optStr(typed.tool, 256) ||
      !optStr(typed.server, 256) ||
      !optStr(typed.name, 256) ||
      !optStr(typed.path, 1024) ||
      !optStr(typed.description, 1024) ||
      !optBool(typed.background) ||
      !optStr(typed.output, 4096) ||
      !optStr(typed.status, 256) ||
      !optStr(typed.text, 65536)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    return;
  }
  if (kind === "item/completed") {
    const item = params.item;
    if (
      !only(["item", "turnId"]) ||
      (params.turnId !== undefined &&
        params.turnId !== null &&
        (typeof params.turnId !== "string" || params.turnId.length > 256)) ||
      !item ||
      typeof item !== "object" ||
      Array.isArray(item)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    const typed = item as Record<string, unknown>;
    const itemKeys = Object.keys(typed);
    const optText = (value: unknown, maxBytes: number): boolean =>
      value === undefined || value === null || withinUtf8Bytes(value, maxBytes);
    const optShort = (value: unknown, maxLen: number): boolean =>
      value === undefined ||
      value === null ||
      (typeof value === "string" && value.length <= maxLen);
    const optBool = (value: unknown): boolean =>
      value === undefined || value === null || typeof value === "boolean";
    if (
      typeof typed.id !== "string" ||
      typed.id.length > 256 ||
      (typed.type === "agentMessage" &&
        (!withinUtf8Bytes(typed.text, MAX_REMOTE_EVENT_TEXT_BYTES) ||
          itemKeys.some((key) => !["id", "type", "text"].includes(key)))) ||
      (typed.type === "commandExecution" &&
        (itemKeys.some(
          (key) =>
            ![
              "id",
              "type",
              "command",
              "output",
              "description",
              "background",
              "status",
              "exitCode",
              "toolName",
            ].includes(key),
        ) ||
          !optShort(typed.command, 65536) ||
          !optText(typed.output, MAX_REMOTE_EVENT_TEXT_BYTES) ||
          !optShort(typed.description, 1024) ||
          !optBool(typed.background) ||
          !optShort(typed.status, 256) ||
          !optShort(typed.toolName, 256) ||
          (typed.exitCode !== undefined &&
            typed.exitCode !== null &&
            (typeof typed.exitCode !== "number" ||
              !Number.isSafeInteger(typed.exitCode))))) ||
      ((typed.type === "thinking" || typed.type === "reasoning") &&
        (!optText(typed.text, MAX_REMOTE_EVENT_TEXT_BYTES) ||
          itemKeys.some((key) => !["id", "type", "text"].includes(key)))) ||
      (typed.type === "fileChange" &&
        (itemKeys.some(
          (key) =>
            ![
              "id",
              "type",
              "path",
              "diff",
              "patch",
              "output",
              "description",
              "background",
              "status",
              "name",
            ].includes(key),
        ) ||
          !optShort(typed.path, 1024) ||
          !optShort(typed.name, 256) ||
          !optShort(typed.description, 1024) ||
          !optBool(typed.background) ||
          !optShort(typed.status, 256) ||
          !optText(typed.diff, MAX_REMOTE_EVENT_TEXT_BYTES) ||
          !optText(typed.patch, MAX_REMOTE_EVENT_TEXT_BYTES) ||
          !optText(typed.output, MAX_REMOTE_EVENT_TEXT_BYTES))) ||
      ((typed.type === "toolCall" || typed.type === "mcpToolCall") &&
        (itemKeys.some(
          (key) =>
            ![
              "id",
              "type",
              "name",
              "tool",
              "server",
              "input",
              "output",
              "description",
              "background",
              "status",
            ].includes(key),
        ) ||
          !optShort(typed.name, 256) ||
          !optShort(typed.tool, 256) ||
          !optShort(typed.server, 256) ||
          !optShort(typed.description, 1024) ||
          !optBool(typed.background) ||
          !optShort(typed.status, 256) ||
          !optShort(typed.input, 65536) ||
          !optText(typed.output, MAX_REMOTE_EVENT_TEXT_BYTES))) ||
      (typed.type === "userMessage" &&
        (itemKeys.some((k) => !["id", "type", "text", "content", "images"].includes(k)) ||
          !optText(typed.text, MAX_REMOTE_EVENT_TEXT_BYTES) ||
          (typed.content !== undefined && typed.content !== null && JSON.stringify(typed.content).length > 65536) ||
          !isValidMessageImages(typed.images))) ||
      ![
        "agentMessage",
        "commandExecution",
        "userMessage",
        "thinking",
        "reasoning",
        "fileChange",
        "toolCall",
        "mcpToolCall",
      ].includes(typed.type as string)
    )
      throw new RemoteStoreError("unsafe_provider_event");
    return;
  }
  throw new RemoteStoreError("unsafe_provider_event");
}

export interface RemoteReceipt {
  client_cmd_id: string;
  hub_session_id: string;
  status: "accepted" | "rejected" | "failed" | "indeterminate";
  code: string | null;
  result: {
    binding?: RemoteBinding;
    turn?: { id: string };
    approval_id?: string;
    question_id?: string;
    response_sent?: boolean;
    detached?: boolean;
    ok?: boolean;
    interrupted?: boolean;
    already_completed?: boolean;
    stale_turn?: boolean;
  } | null;
}

export function parseRemoteReceipt(value: unknown): RemoteReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new RemoteStoreError("invalid_receipt");
  const receipt = value as Record<string, unknown>;
  if (
    Object.keys(receipt).some(
      (key) =>
        ![
          "client_cmd_id",
          "hub_session_id",
          "status",
          "code",
          "result",
        ].includes(key),
    ) ||
    typeof receipt.client_cmd_id !== "string" ||
    !receipt.client_cmd_id.trim() ||
    receipt.client_cmd_id.length > 128 ||
    typeof receipt.hub_session_id !== "string" ||
    !receipt.hub_session_id.trim() ||
    receipt.hub_session_id.length > 128 ||
    !["accepted", "rejected", "failed", "indeterminate"].includes(
      receipt.status as string,
    ) ||
    (receipt.code !== null &&
      (typeof receipt.code !== "string" || receipt.code.length > 128))
  )
    throw new RemoteStoreError("invalid_receipt");
  let result: RemoteReceipt["result"] = null;
  if (receipt.result !== null) {
    if (
      !receipt.result ||
      typeof receipt.result !== "object" ||
      Array.isArray(receipt.result)
    )
      throw new RemoteStoreError("invalid_receipt");
    const rawResult = receipt.result as Record<string, unknown>;
    if (
      Object.keys(rawResult).some(
        (key) =>
          ![
            "binding",
            "turn",
            "approval_id",
            "question_id",
            "response_sent",
            "detached",
            "ok",
            "interrupted",
            "already_completed",
            "stale_turn",
          ].includes(key),
      )
    )
      throw new RemoteStoreError("invalid_receipt");
    result = {};
    if (rawResult.binding !== undefined) {
      try {
        result.binding = parseRemoteBinding(rawResult.binding);
      } catch {
        throw new RemoteStoreError("invalid_receipt");
      }
    }
    if (rawResult.turn !== undefined) {
      const turn = rawResult.turn as Record<string, unknown>;
      if (
        !rawResult.turn ||
        typeof rawResult.turn !== "object" ||
        Array.isArray(rawResult.turn) ||
        Object.keys(turn).some((key) => key !== "id") ||
        typeof turn.id !== "string" ||
        !turn.id ||
        turn.id.length > 256
      )
        throw new RemoteStoreError("invalid_receipt");
      result.turn = { id: turn.id };
    }
    if (rawResult.approval_id !== undefined) {
      if (
        typeof rawResult.approval_id !== "string" ||
        !/^approval-[0-9a-f]{64}$/u.test(rawResult.approval_id)
      )
        throw new RemoteStoreError("invalid_receipt");
      result.approval_id = rawResult.approval_id;
    }
    if (rawResult.response_sent !== undefined) {
      if (typeof rawResult.response_sent !== "boolean")
        throw new RemoteStoreError("invalid_receipt");
      result.response_sent = rawResult.response_sent;
    }
    if (rawResult.question_id !== undefined) {
      if (
        typeof rawResult.question_id !== "string" ||
        !/^[A-Za-z0-9._:-]{1,128}$/u.test(rawResult.question_id)
      )
        throw new RemoteStoreError("invalid_receipt");
      result.question_id = rawResult.question_id;
    }
    for (const boolKey of [
      "detached",
      "ok",
      "interrupted",
      "already_completed",
      "stale_turn",
    ] as const) {
      if (rawResult[boolKey] !== undefined) {
        if (typeof rawResult[boolKey] !== "boolean")
          throw new RemoteStoreError("invalid_receipt");
        result[boolKey] = rawResult[boolKey];
      }
    }
  }
  return {
    client_cmd_id: receipt.client_cmd_id,
    hub_session_id: receipt.hub_session_id,
    status: receipt.status as RemoteReceipt["status"],
    code: receipt.code as string | null,
    result,
  };
}
