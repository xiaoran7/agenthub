export {
  OPTIMISTIC_PROMPT_TTL_MS,
  cleanBannerText,
  inferModelContextWindow,
  isRedactedPathOnly,
  isTransientRemoteError,
  isTransientRemoteMessage,
  latestContextUsage,
  nextOptimisticPromptNeeded,
  optimisticPromptLanded,
  pendingOptimisticPrompts,
  pruneOptimisticPrompts,
  readableRemoteText,
  rebaseOptimisticPromptsAfterSeed,
  remoteError,
  type OptimisticPrompt,
  type OptimisticSettlementOptions,
  type RemoteContextUsage,
} from "@xiaoran7/agenthub-remote-core/fold";

export async function remoteRequest<T>(
  path: string,
  body?: unknown,
  timeoutMs = 25000,
  userId?: string,
  externalSignal?: AbortSignal,
  priority?: "high" | "low" | "auto",
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal !== undefined) {
    if (externalSignal.aborted) {
      throw new Error("request_aborted");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("request_timeout"));
  }, timeoutMs);
  let response: Response;
  let rawText: string;
  const serializedBody = body === undefined ? undefined : JSON.stringify(body);
  const useKeepalive =
    serializedBody !== undefined &&
    externalSignal === undefined &&
    serializedBody.length <= 60_000;
  try {
    response = await fetch(`/v3/remote${path}`, {
      method: serializedBody === undefined ? "GET" : "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        ...(userId === undefined || userId === ""
          ? {}
          : { "x-user-id": userId }),
      },
      signal: controller.signal,
      ...(priority ? { priority } : {}),
      ...(useKeepalive ? { keepalive: true } : {}),
      ...(serializedBody === undefined ? {} : { body: serializedBody }),
    } as RequestInit);
    rawText = await response.text();
  } catch (err) {
    if (timedOut) {
      throw new Error("request_timeout");
    }
    if (
      externalSignal?.aborted ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      throw new Error("request_aborted");
    }
    if (err instanceof TypeError && /fetch|network|failed/i.test(err.message)) {
      throw new Error("gateway_unreachable");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
  let value: (T & { error?: string }) | undefined;
  if (rawText.trim().length > 0) {
    try {
      value = JSON.parse(rawText) as T & { error?: string };
    } catch {
      value = undefined;
    }
  }
  if (!response.ok) {
    const code =
      response.status === 401
        ? "authentication_required"
        : response.status === 413
          ? "payload_too_large"
          : response.status === 404 && path === "/sessions"
            ? "remote_not_enabled"
            : (value?.error ?? "remote_unavailable");
    const error = new Error(code);
    if (response.status >= 400 && response.status < 500) {
      error.name = "RemoteRequestRejected";
    }
    throw error;
  }
  if (value === undefined) {
    throw new Error("remote_unavailable");
  }
  return value;
}
