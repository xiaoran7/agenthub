import { useMemo } from "react";
import {
  conversationItems,
  latestTurnFailure,
  pendingApprovals,
  pendingQuestions,
  settledConversationItems,
  type RemoteCommandRecord,
  type RemoteEvent,
  type RemoteSession,
} from "@xiaoran7/agenthub-remote-core/fold";

export function useRemoteSessionItems(
  events: RemoteEvent[],
  commands: RemoteCommandRecord[],
  selected: string,
  session?: RemoteSession | undefined,
) {
  const activeTurnId = session?.binding.current_turn_id ?? null;
  const activeHubId = session?.binding.hub_session_id ?? "";
  const items = useMemo(
    () => conversationItems(events, commands, `${selected}/`, activeTurnId),
    [events, commands, selected, activeTurnId],
  );
  const settledItems = useMemo(
    () => settledConversationItems(items, events, commands, activeTurnId),
    [items, events, commands, activeTurnId],
  );
  const approvals = useMemo(
    () => pendingApprovals(events, activeHubId),
    [events, activeHubId],
  );
  const questions = useMemo(
    () => pendingQuestions(events, activeHubId),
    [events, activeHubId],
  );
  const turnFailure = useMemo(
    () => latestTurnFailure(events, activeHubId),
    [events, activeHubId],
  );
  return { items, settledItems, approvals, questions, turnFailure };
}
