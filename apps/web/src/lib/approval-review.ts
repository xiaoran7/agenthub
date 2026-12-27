import type { RemotePendingApproval } from "@agent-pulse/contracts/remote";

export type ApprovalRiskLevel = NonNullable<
  RemotePendingApproval["risk_level"]
>;

export interface ApprovalRiskBadgeMeta {
  level: ApprovalRiskLevel;
  label: string;
}

export function approvalHasDiff(approval: {
  diff?: string | undefined;
}): boolean {
  return typeof approval.diff === "string" && approval.diff.trim().length > 0;
}

export function approvalRequiresFullReview(approval: {
  risk_level?: RemotePendingApproval["risk_level"] | undefined;
  diff?: string | undefined;
}): boolean {
  return approval.risk_level === "high" || approvalHasDiff(approval);
}

export function approvalRiskBadgeMeta(
  riskLevel: RemotePendingApproval["risk_level"] | undefined,
): ApprovalRiskBadgeMeta {
  if (riskLevel === "high") {
    return { level: "high", label: "高风险拦截" };
  }
  if (riskLevel === "medium") {
    return { level: "medium", label: "中风险操作" };
  }
  return { level: "low", label: "受控操作" };
}
