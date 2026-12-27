import type { DeviceRecord } from "../../lib/types";

export function resolveInitialPluginRunner(
  devices: readonly DeviceRecord[] | undefined,
  preferredRunnerId?: string,
): string {
  const initialActive = (devices ?? []).filter((d) => !d.revoked);
  if (
    preferredRunnerId &&
    initialActive.some((d) => d.device_id === preferredRunnerId)
  ) {
    return preferredRunnerId;
  }
  if (initialActive.length > 0) {
    return (
      initialActive.find((d) => d.online)?.device_id ??
      initialActive[0]!.device_id
    );
  }
  return "";
}

export function resolvePreferredPluginRunnerSync(params: {
  preferredRunnerId?: string | undefined;
  lastAppliedPreferredId?: string | undefined;
  runnerIds: readonly string[];
}): {
  nextRunnerId?: string;
  nextLastAppliedPreferredId?: string | undefined;
} {
  const { preferredRunnerId, lastAppliedPreferredId, runnerIds } = params;
  if (!preferredRunnerId) {
    return { nextLastAppliedPreferredId: undefined };
  }
  if (
    preferredRunnerId !== lastAppliedPreferredId &&
    runnerIds.includes(preferredRunnerId)
  ) {
    return {
      nextRunnerId: preferredRunnerId,
      nextLastAppliedPreferredId: preferredRunnerId,
    };
  }
  return { nextLastAppliedPreferredId: lastAppliedPreferredId };
}
