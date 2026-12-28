import {
  looksLikeBackgroundTaskOutput,
  mutableItem,
  type ConversationFold,
} from "./remote-transcript-events.js";

function closeOpenThinking(fold: ConversationFold): void {
  for (let idx = 0; idx < fold.items.length; idx++) {
    const current = fold.items[idx]!;
    if (
      current.kind === "assistant" &&
      current.text.includes("<thinking>") &&
      !current.text.includes("</thinking>")
    ) {
      mutableItem(fold, current).text = `${current.text}</thinking>`;
    }
  }
}

export function closeOpenThinkingAndToolsOnTurnComplete(
  fold: ConversationFold,
): void {
  closeOpenThinking(fold);
  for (let idx = 0; idx < fold.items.length; idx++) {
    const current = fold.items[idx]!;
    if (current.kind === "tool" && current.status === "running") {
      if (
        current.background === true ||
        (current.background !== false &&
          looksLikeBackgroundTaskOutput(current.output ?? current.text))
      ) {
        continue;
      }
      const copy = mutableItem(fold, current);
      copy.status = "completed";
      copy.text = "工具执行已完成";
    }
  }
  fold.runningToolsByTurn.clear();
  fold.runningToolsByCmd.clear();
}

export function closeOpenThinkingAndToolsOnHostLost(
  fold: ConversationFold,
): void {
  closeOpenThinking(fold);
  for (let idx = 0; idx < fold.items.length; idx++) {
    const current = fold.items[idx]!;
    if (current.kind === "tool" && current.status === "running") {
      const copy = mutableItem(fold, current);
      copy.status = "failed";
      copy.background = false;
      copy.text = "宿主连接中断，执行已终止";
    }
  }
  fold.runningToolsByTurn.clear();
  fold.runningToolsByCmd.clear();
  fold.planSteps = [];
}
