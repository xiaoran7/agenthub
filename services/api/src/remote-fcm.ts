import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

import type { RemoteFcmTokenStore } from "./remote-fcm-store.js";
import {
  cleanSnippet,
  strField,
  asObj,
  workspaceBasename,
} from "./remote-fcm-content.js";

const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const OAUTH_REFRESH_MARGIN_MS = 5 * 60_000;
const HTTP_TIMEOUT_MS = 10_000;
const REPLY_COOLDOWN_MS = 8_000;
const ERROR_COOLDOWN_MS = 10_000;
const MAX_SNIPPET_CACHE = 256;
const MAX_STATE_CACHE = 512;

export interface FcmServiceAccount {
  readonly project_id: string;
  readonly client_email: string;
  readonly private_key: string;
  readonly token_uri: string;
}

export type FcmDeliveryResult = "sent" | "unregistered" | "failed";

export interface FcmTransport {
  readonly enabled: boolean;
  sendDataMessage(
    token: string,
    data: Record<string, string>,
    deviceLabel?: string,
  ): Promise<FcmDeliveryResult>;
}

function resolveNotificationChannelId(
  type: string,
  deviceLabel: string,
): string {
  if (/^osmat\b/i.test(deviceLabel.trim())) {
    return "osmat_alerts_v3";
  }
  if (type === "approval" || type === "question") {
    return "agenthub_requests_v3";
  }
  if (type === "error") {
    return "agenthub_errors_v3";
  }
  return "agenthub_replies_v3";
}

export function parseFcmServiceAccount(raw: string): FcmServiceAccount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let text = trimmed;
  if (!trimmed.startsWith("{")) {
    try {
      text = Buffer.from(trimmed, "base64").toString("utf8").trim();
    } catch {
      return null;
    }
  }
  let parsed: Record<string, unknown>;
  try {
    const obj = JSON.parse(text) as unknown;
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
      return null;
    }
    parsed = obj as Record<string, unknown>;
  } catch {
    return null;
  }
  const projectId =
    typeof parsed.project_id === "string" ? parsed.project_id.trim() : "";
  const clientEmail =
    typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const privateKey =
    typeof parsed.private_key === "string" ? parsed.private_key.trim() : "";
  const tokenUri =
    typeof parsed.token_uri === "string" && parsed.token_uri.trim().length > 0
      ? parsed.token_uri.trim()
      : DEFAULT_TOKEN_URI;
  if (
    !projectId ||
    !clientEmail ||
    !privateKey.includes("PRIVATE KEY") ||
    !/^https:\/\//u.test(tokenUri)
  ) {
    return null;
  }
  return {
    project_id: projectId,
    client_email: clientEmail,
    private_key: privateKey,
    token_uri: tokenUri,
  };
}

export function loadFcmServiceAccountFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): FcmServiceAccount | null {
  const filePath = env.AGENTHUB_FCM_SERVICE_ACCOUNT_FILE?.trim();
  if (filePath) {
    const raw = readFileSync(filePath, "utf8");
    const parsed = parseFcmServiceAccount(raw);
    if (!parsed) {
      throw new Error(
        "AGENTHUB_FCM_SERVICE_ACCOUNT_FILE does not contain a valid Firebase service account JSON",
      );
    }
    return parsed;
  }
  const rawJson = env.AGENTHUB_FCM_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    const parsed = parseFcmServiceAccount(rawJson);
    if (!parsed) {
      throw new Error(
        "AGENTHUB_FCM_SERVICE_ACCOUNT_JSON is not a valid Firebase service account JSON",
      );
    }
    delete env.AGENTHUB_FCM_SERVICE_ACCOUNT_JSON;
    return parsed;
  }
  return null;
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

export function createServiceAccountJwt(
  account: FcmServiceAccount,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64Url(
    JSON.stringify({
      iss: account.client_email,
      scope: FCM_SCOPE,
      aud: account.token_uri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(account.private_key));
  return `${signingInput}.${signature}`;
}

export class FcmHttpV1Client implements FcmTransport {
  readonly enabled = true;
  private cachedToken: { token: string; expiresAtMs: number } | null = null;
  private inflightToken: Promise<string> | null = null;
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly account: FcmServiceAccount,
    fetchImpl?: typeof fetch,
  ) {
    this.fetchFn = fetchImpl ?? fetch;
  }

  private async getAccessToken(): Promise<string> {
    const nowMs = Date.now();
    if (
      this.cachedToken &&
      this.cachedToken.expiresAtMs - OAUTH_REFRESH_MARGIN_MS > nowMs
    ) {
      return this.cachedToken.token;
    }
    if (this.inflightToken) return this.inflightToken;
    this.inflightToken = (async () => {
      const assertion = createServiceAccountJwt(
        this.account,
        Math.floor(Date.now() / 1000),
      );
      const body = new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      });
      const res = await this.fetchFn(this.account.token_uri, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: body.toString(),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`fcm_oauth_http_${res.status}`);
      }
      const json = (await res.json()) as {
        access_token?: unknown;
        expires_in?: unknown;
      };
      const accessToken =
        typeof json.access_token === "string" ? json.access_token : "";
      if (!accessToken) throw new Error("fcm_oauth_missing_token");
      const expiresInSec =
        typeof json.expires_in === "number" && json.expires_in > 60
          ? json.expires_in
          : 3600;
      this.cachedToken = {
        token: accessToken,
        expiresAtMs: Date.now() + expiresInSec * 1000,
      };
      return accessToken;
    })().finally(() => {
      this.inflightToken = null;
    });
    return this.inflightToken;
  }

  async sendDataMessage(
    token: string,
    data: Record<string, string>,
    deviceLabel = "",
  ): Promise<FcmDeliveryResult> {
    const msgType = (data.type ?? "").trim().toLowerCase();
    const isSilentCancel =
      msgType === "cancel_approval" || msgType === "cancel_question";
    const channelId = resolveNotificationChannelId(msgType, deviceLabel);
    const payloadData: Record<string, string> = isSilentCancel
      ? data
      : { ...data, channel_id: channelId };
    const tokenTail = token.length > 6 ? token.slice(-6) : "***";
    try {
      const accessToken = await this.getAccessToken();
      const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.account.project_id)}/messages:send`;
      const message: Record<string, unknown> = {
        token,
        data: payloadData,
        android: {
          priority: isSilentCancel ? "NORMAL" : "HIGH",
          ttl: isSilentCancel ? "300s" : "3600s",
        },
      };
      const res = await this.fetchFn(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ message }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (res.ok) return "sent";
      const errText = await res.text().catch(() => "");
      console.warn(
        `[agenthub-fcm] send failed type=${msgType || "unknown"} token=...${tokenTail} status=${res.status} detail=${errText.slice(0, 180)}`,
      );
      if (
        res.status === 404 ||
        errText.includes("UNREGISTERED") ||
        errText.includes("registration-token-not-registered")
      ) {
        return "unregistered";
      }
      if (res.status === 401) {
        this.cachedToken = null;
      }
      return "failed";
    } catch (err) {
      console.warn(
        `[agenthub-fcm] send error type=${msgType || "unknown"} token=...${tokenTail} err=${err instanceof Error ? err.message : String(err)}`,
      );
      return "failed";
    }
  }
}

export interface FcmSendSummary {
  readonly enabled: boolean;
  readonly sent: number;
  readonly failed: number;
  readonly pruned: number;
}

export class RemoteFcmDispatcher {
  private readonly approvalAlerts = new Map<
    string,
    {
      owner: string;
      runnerId: string;
      hub: string;
      turn: string;
      cancel: () => void;
    }
  >();
  private readonly lastStateBySession = new Map<string, string>();
  private readonly snippetBySession = new Map<string, string>();
  private readonly titleBySession = new Map<string, string>();
  private readonly lastDoneAtBySession = new Map<string, number>();
  private readonly lastErrorAtBySession = new Map<string, number>();

  constructor(
    private readonly tokenStore: RemoteFcmTokenStore,
    private readonly transport: FcmTransport | null,
    private readonly nowMs: () => number = () => Date.now(),
  ) {}

  isEnabled(): boolean {
    return this.transport?.enabled === true;
  }

  private rememberBounded<T>(
    map: Map<string, T>,
    key: string,
    value: T,
    limit: number,
  ): void {
    map.delete(key);
    map.set(key, value);
    if (map.size > limit) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }

  private rememberTitle(
    sessionKey: string,
    binding: Record<string, unknown> | undefined,
  ): void {
    if (!binding) return;
    const label =
      strField(binding, "title") ||
      workspaceBasename(strField(binding, "workspace_path"));
    if (label) {
      this.rememberBounded(
        this.titleBySession,
        sessionKey,
        label,
        MAX_STATE_CACHE,
      );
    }
  }

  private shouldThrottle(
    map: Map<string, number>,
    key: string,
    cooldownMs: number,
  ): boolean {
    const now = this.nowMs();
    const prev = map.get(key) ?? 0;
    if (now - prev < cooldownMs) return true;
    this.rememberBounded(map, key, now, MAX_STATE_CACHE);
    return false;
  }

  async sendToOwner(
    owner: string,
    data: Record<string, string>,
    subscriberUserId?: string,
  ): Promise<FcmSendSummary> {
    if (!this.transport?.enabled) {
      return { enabled: false, sent: 0, failed: 0, pruned: 0 };
    }
    const tokens = this.tokenStore.listForOwner(owner, subscriberUserId);
    if (tokens.length === 0) {
      return { enabled: true, sent: 0, failed: 0, pruned: 0 };
    }
    let sent = 0;
    let failed = 0;
    let pruned = 0;
    await Promise.all(
      tokens.map(async ({ token, device_label }) => {
        const res = await this.transport!.sendDataMessage(
          token,
          data,
          device_label,
        );
        if (res === "sent") {
          sent += 1;
        } else if (res === "unregistered") {
          this.tokenStore.deleteTokenGlobally(token);
          pruned += 1;
        } else {
          failed += 1;
        }
      }),
    );
    console.log(
      `[agenthub-fcm] dispatched type=${data.type ?? "unknown"} devices=${tokens.length} sent=${sent} failed=${failed} pruned=${pruned}`,
    );
    return { enabled: true, sent, failed, pruned };
  }

  async sendTestPush(
    owner: string,
    subscriberUserId?: string,
  ): Promise<FcmSendSummary> {
    const payload = {
      type: "test",
      event_id: `fcm_test:${this.nowMs()}`,
      title: "AgentHub 系统推送已就绪",
      body: "无需常驻通知栏，后台与划掉应用后均可实时收到审批与完成提醒。",
    };
    return this.sendToOwner(owner, payload, subscriberUserId);
  }

  async onRunnerFrame(
    owner: string,
    runnerId: string,
    payload: Record<string, unknown>,
    lookupTitle?: (hubId: string) => string | undefined,
  ): Promise<FcmSendSummary | null> {
    const event = asObj(payload.event);
    const lost = payload.type === "host_lost";
    if (lost || event?.kind === "turn/completed") {
      const hub = strField(event, "hub_session_id");
      const turn = strField(
        asObj(asObj(asObj(event?.raw)?.params)?.turn),
        "id",
      );
      for (const alert of this.approvalAlerts.values()) {
        if (alert.owner !== owner || alert.runnerId !== runnerId) continue;
        if (
          lost ||
          (alert.hub === hub && (!turn || !alert.turn || alert.turn === turn))
        ) {
          alert.cancel();
        }
      }
    }
    const pushData = this.classifyFrame(owner, runnerId, payload, lookupTitle);
    if (!pushData) return null;
    if (!this.transport?.enabled) return null;
    if (pushData.approval_id) {
      const key = JSON.stringify([owner, runnerId, pushData.approval_id]);
      if (pushData.type === "cancel_approval") {
        const alert = this.approvalAlerts.get(key);
        if (alert) {
          alert.cancel();
          return null;
        }
      } else if (pushData.type === "approval") {
        if (this.approvalAlerts.has(key)) return null;
        const pending = await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(true), 600);
          this.approvalAlerts.set(key, {
            owner,
            runnerId,
            hub: pushData.hub_session_id ?? "",
            turn: strField(asObj(event?.approval), "turn_id"),
            cancel() {
              clearTimeout(timer);
              resolve(false);
            },
          });
        });
        this.approvalAlerts.delete(key);
        if (!pending) return null;
      }
    }
    return this.sendToOwner(owner, pushData);
  }

  classifyFrame(
    _owner: string,
    runnerId: string,
    payload: Record<string, unknown>,
    lookupTitle?: (hubId: string) => string | undefined,
  ): Record<string, string> | null {
    const payloadType = strField(payload, "type");
    if (payloadType === "host_lost") {
      return {
        type: "error",
        event_id: `host_lost:${runnerId}:${this.nowMs()}`,
        runner_id: runnerId,
        title: "电脑端连接已中断",
        body: "Runner 宿主进程异常退出或失联，请检查电脑端状态。",
      };
    }
    if (payloadType === "receipt") {
      const receipt = asObj(payload.receipt);
      const result = asObj(receipt?.result);
      if (
        strField(receipt, "status") === "accepted" &&
        result?.response_sent === true
      ) {
        const approvalId = strField(result, "approval_id");
        if (approvalId) {
          return { type: "cancel_approval", approval_id: approvalId };
        }
        const questionId = strField(result, "question_id");
        if (questionId) {
          return { type: "cancel_question", question_id: questionId };
        }
      }
      return null;
    }
    const ev = asObj(payload.event);
    if (!ev) return null;
    const kind = strField(ev, "kind");
    const hubId = strField(ev, "hub_session_id");
    const hostGen = strField(ev, "host_generation");
    const eventId = strField(ev, "event_id");
    const binding = asObj(ev.binding);
    const sessionKey = hubId ? `${runnerId}/${hubId}` : "";
    if (sessionKey) this.rememberTitle(sessionKey, binding);

    if (kind === "approval_requested") {
      const appr = asObj(ev.approval);
      const approvalId =
        strField(appr, "approval_id") || strField(ev, "approval_id");
      if (!approvalId) return null;
      const apprHub = strField(appr, "hub_session_id") || hubId;
      const apprGen = strField(appr, "host_generation") || hostGen;
      const title =
        cleanSnippet(appr?.summary ?? appr?.title ?? "等待审批放行", 100) ||
        "等待审批放行";
      const body =
        cleanSnippet(
          appr?.command ??
            appr?.detail ??
            appr?.description ??
            "电脑端 Agent 等待授权放行",
          240,
        ) || "电脑端 Agent 等待授权放行";
      return {
        type: "approval",
        event_id: eventId || `appr:${approvalId}`,
        runner_id: runnerId,
        hub_session_id: apprHub,
        host_generation: apprGen,
        approval_id: approvalId,
        title,
        body,
        can_approve: appr?.can_approve === false ? "false" : "true",
        can_decline: appr?.can_decline === false ? "false" : "true",
      };
    }
    if (kind === "approval_resolved") {
      const approvalId =
        strField(ev, "approval_id") ||
        strField(asObj(ev.approval), "approval_id");
      return approvalId
        ? { type: "cancel_approval", approval_id: approvalId }
        : null;
    }
    if (kind === "question_requested") {
      const q = asObj(ev.question);
      const qId = strField(q, "question_id") || strField(ev, "question_id");
      if (!qId || !hubId) return null;
      const title =
        cleanSnippet(q?.header ?? "Agent 等待你的回答", 100) ||
        "Agent 等待你的回答";
      const body =
        cleanSnippet(q?.prompt ?? "请打开会话回答 Agent 的问题", 240) ||
        "请打开会话回答 Agent 的问题";
      return {
        type: "question",
        event_id: eventId || `q:${qId}`,
        runner_id: runnerId,
        hub_session_id: hubId,
        question_id: qId,
        title,
        body,
      };
    }
    if (kind === "question_resolved") {
      const qId =
        strField(ev, "question_id") ||
        strField(asObj(ev.question), "question_id");
      return qId ? { type: "cancel_question", question_id: qId } : null;
    }
    if (!hubId) return null;

    const rawParams = asObj(asObj(ev.raw)?.params);
    if (kind === "item/started" || kind === "item/reasoning/delta") {
      this.rememberBounded(
        this.lastStateBySession,
        sessionKey,
        "running",
        MAX_STATE_CACHE,
      );
      return null;
    }
    if (kind === "item/agentMessage/delta") {
      this.rememberBounded(
        this.lastStateBySession,
        sessionKey,
        "running",
        MAX_STATE_CACHE,
      );
      const delta = typeof rawParams?.delta === "string" ? rawParams.delta : "";
      if (delta) {
        const prev = this.snippetBySession.get(sessionKey) ?? "";
        this.rememberBounded(
          this.snippetBySession,
          sessionKey,
          (prev + delta).slice(-600),
          MAX_SNIPPET_CACHE,
        );
      }
      return null;
    }
    if (kind === "item/completed") {
      const item = asObj(rawParams?.item);
      if (strField(item, "type") === "agentMessage") {
        const text = cleanSnippet(item?.text, 300);
        if (text) {
          this.rememberBounded(
            this.snippetBySession,
            sessionKey,
            text,
            MAX_SNIPPET_CACHE,
          );
        }
      }
      return null;
    }
    if (kind === "turn/started") {
      this.rememberBounded(
        this.lastStateBySession,
        sessionKey,
        "running",
        MAX_STATE_CACHE,
      );
      this.snippetBySession.delete(sessionKey);
      return null;
    }
    if (kind === "turn/completed") {
      const turn = asObj(rawParams?.turn);
      const status = strField(turn, "status").toLowerCase();
      const errObj = asObj(turn?.error);
      const turnError = cleanSnippet(errObj?.message ?? turn?.error, 240);
      const failed =
        status === "failed" || status === "error" || turnError.length > 0;
      this.rememberBounded(
        this.lastStateBySession,
        sessionKey,
        failed ? "error" : "idle",
        MAX_STATE_CACHE,
      );
      if (failed) {
        if (
          this.shouldThrottle(
            this.lastErrorAtBySession,
            sessionKey,
            ERROR_COOLDOWN_MS,
          )
        ) {
          return null;
        }
        return {
          type: "error",
          event_id:
            eventId ||
            `turn_err:${sessionKey}:${strField(turn, "id") || this.nowMs()}`,
          runner_id: runnerId,
          hub_session_id: hubId,
          title: "Agent 执行失败",
          body: turnError || "本轮任务执行失败，请打开会话查看详情。",
        };
      }
      if (
        this.shouldThrottle(
          this.lastDoneAtBySession,
          sessionKey,
          REPLY_COOLDOWN_MS,
        )
      ) {
        return null;
      }
      const label =
        this.titleBySession.get(sessionKey) || lookupTitle?.(hubId) || "";
      const preview =
        cleanSnippet(turn?.output, 240) ||
        cleanSnippet(this.snippetBySession.get(sessionKey), 240);
      this.snippetBySession.delete(sessionKey);
      return {
        type: "reply",
        event_id:
          eventId ||
          `turn_done:${sessionKey}:${strField(turn, "id") || this.nowMs()}`,
        runner_id: runnerId,
        hub_session_id: hubId,
        host_generation: hostGen,
        title: label ? `${label} 已完成` : "Agent 回复已完成",
        body: preview || "本轮任务已结束，点击查看完整输出或快速回复。",
        allow_quick_reply:
          binding?.control_connected === true ? "true" : "false",
      };
    }
    if (kind === "thread/status/changed") {
      const statusType = strField(
        asObj(rawParams?.status),
        "type",
      ).toLowerCase();
      const bindingState = strField(binding, "execution_state").toLowerCase();
      const nextState =
        bindingState ||
        (statusType === "active" || statusType === "running"
          ? "running"
          : statusType === "idle"
            ? "idle"
            : "");
      const activeTurn = strField(binding, "current_turn_id");
      if (nextState === "idle" && activeTurn) return null;
      const prevState = this.lastStateBySession.get(sessionKey);
      if (nextState) {
        this.rememberBounded(
          this.lastStateBySession,
          sessionKey,
          nextState,
          MAX_STATE_CACHE,
        );
      }
      if (prevState === "running" && nextState === "idle") {
        if (
          this.shouldThrottle(
            this.lastDoneAtBySession,
            sessionKey,
            REPLY_COOLDOWN_MS,
          )
        ) {
          return null;
        }
        const label =
          this.titleBySession.get(sessionKey) || lookupTitle?.(hubId) || "";
        const preview = cleanSnippet(
          this.snippetBySession.get(sessionKey),
          240,
        );
        this.snippetBySession.delete(sessionKey);
        return {
          type: "reply",
          event_id: eventId || `state_done:${sessionKey}:${this.nowMs()}`,
          runner_id: runnerId,
          hub_session_id: hubId,
          host_generation: hostGen || strField(binding, "host_generation"),
          title: label ? `${label} 已完成` : "Agent 回复已完成",
          body: preview || "本轮任务已结束，点击查看完整输出。",
          allow_quick_reply:
            binding?.control_connected === true ? "true" : "false",
        };
      }
      return null;
    }
    if (kind === "error") {
      if (rawParams?.willRetry === true) return null;
      if (
        this.shouldThrottle(
          this.lastErrorAtBySession,
          sessionKey,
          ERROR_COOLDOWN_MS,
        )
      ) {
        return null;
      }
      const errMsg = cleanSnippet(
        asObj(rawParams?.error)?.message ??
          rawParams?.message ??
          "本轮任务执行出错，请打开会话查看。",
        240,
      );
      return {
        type: "error",
        event_id: eventId || `err:${sessionKey}:${this.nowMs()}`,
        runner_id: runnerId,
        hub_session_id: hubId,
        title: "Agent 执行异常",
        body: errMsg || "本轮任务执行出错，请打开会话查看。",
      };
    }
    return null;
  }
}

export function createRemoteFcmDispatcherFromEnv(
  tokenStore: RemoteFcmTokenStore,
  env: NodeJS.ProcessEnv = process.env,
): RemoteFcmDispatcher {
  const account = loadFcmServiceAccountFromEnv(env);
  const transport = account ? new FcmHttpV1Client(account) : null;
  return new RemoteFcmDispatcher(tokenStore, transport);
}
