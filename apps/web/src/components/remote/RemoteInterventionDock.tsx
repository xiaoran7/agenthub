import type {
  RemotePendingApproval,
  RemotePendingQuestion,
} from "@agent-pulse/contracts/remote";
import type { DeclineFeedbackResult } from "../../lib/decline-feedback";
import { ErrorBoundary } from "../ErrorBoundary";
import { RemoteApprovalCard } from "./RemoteApprovalCard";
import { RemoteQuestionCard } from "./RemoteQuestionCard";

export interface RemoteInterventionDockProps {
  approvals: RemotePendingApproval[];
  questions: RemotePendingQuestion[];
  providerName: string;
  connected: boolean;
  busy: boolean;
  submittingApproval: { id: string; action: "approve" | "decline" } | null;
  submittingQuestionId: string | null;
  onResolveApproval: (approvalId: string, approved: boolean) => void;
  onDeclineWithFeedback?:
    | ((
        approval: RemotePendingApproval,
        feedback: string,
      ) => Promise<DeclineFeedbackResult | boolean> | boolean | void)
    | undefined;
  onAnswerQuestion: (
    questionId: string,
    answer: string | string[],
  ) => Promise<boolean> | void;
}

export function RemoteInterventionDock({
  approvals,
  questions,
  providerName,
  connected,
  busy,
  submittingApproval,
  submittingQuestionId,
  onResolveApproval,
  onDeclineWithFeedback,
  onAnswerQuestion,
}: RemoteInterventionDockProps) {
  if (approvals.length === 0 && questions.length === 0) return null;

  return (
    <div
      className="remote-intervention-dock"
      role="region"
      aria-label="待你处理的授权与提问"
    >
      <div className="remote-intervention-dock-inner">
        {approvals.map((approval) => (
          <ErrorBoundary
            key={approval.approval_id}
            scope="item"
            resetKey={approval.approval_id}
          >
            <RemoteApprovalCard
              approval={approval}
              providerName={providerName}
              connected={connected}
              busy={busy}
              submittingApproval={submittingApproval}
              onResolve={onResolveApproval}
              onDeclineWithFeedback={onDeclineWithFeedback}
            />
          </ErrorBoundary>
        ))}
        {questions.map((q) => (
          <ErrorBoundary
            key={q.question_id}
            scope="item"
            resetKey={q.question_id}
          >
            <RemoteQuestionCard
              question={q}
              connected={connected}
              busy={busy}
              isSubmitting={submittingQuestionId === q.question_id}
              onAnswer={onAnswerQuestion}
            />
          </ErrorBoundary>
        ))}
      </div>
    </div>
  );
}
