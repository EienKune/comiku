import { stageLabels } from "./work-actions";
import { workflowLabels, reviewLabels } from "./work-status";
import { type ReactNode } from "react";
import type { ReviewStatus, WorkflowStatus, Work } from "./workspace-data";
import { Inbox } from "lucide-react";
import { Navigate } from "react-router";
import { Badge, Button, EmptyState, Surface } from "../../components/ui";
import { useAccount } from "../account/account-context";

export function PageState<T>({
  query,
  children,
  empty,
  emptyContent,
}: {
  query: {
    isPending: boolean;
    isError: boolean;
    error: Error | null;
    data?: T;
    refetch: () => unknown;
  };
  children: (data: T) => ReactNode;
  empty?: (data: T) => boolean;
  emptyContent?: ReactNode;
}) {
  if (query.isPending)
    return (
      <Surface className="workspace-state" aria-busy="true">
        正在加载…
      </Surface>
    );
  if (query.isError || !query.data)
    return (
      <Surface className="workspace-state">
        <p role="alert">{query.error?.message ?? "暂时无法读取数据"}</p>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          重新加载
        </Button>
      </Surface>
    );
  if (empty?.(query.data))
    return (
      emptyContent ?? (
        <EmptyState
          icon={<Inbox />}
          title="这里暂时没有内容"
          description="数据创建或流转到这里后会自动显示。"
        />
      )
    );
  return children(query.data);
}

export function PermissionGate({
  permission,
  children,
}: {
  permission: string;
  children: ReactNode;
}) {
  const user = useAccount();
  return user.permissions.includes(permission) ? (
    children
  ) : (
    <Navigate to="/" replace />
  );
}

export function WorkflowBadge({ value }: { value: WorkflowStatus }) {
  const tone = value.includes("translate")
    ? "translation"
    : value.includes("proofread")
      ? "warning"
      : value.includes("typeset")
        ? "violet"
        : value === "published"
          ? "success"
          : "neutral";
  return (
    <Badge tone={tone} dot>
      {workflowLabels[value]}
    </Badge>
  );
}

export function ReviewBadge({ value }: { value: ReviewStatus }) {
  const tone =
    value === "normal" ? "success" : value === "blocked" ? "danger" : "warning";
  return (
    <Badge tone={tone} dot>
      {reviewLabels[value]}
    </Badge>
  );
}

export function TranslationAttentionBadge({ work }: { work: Work }) {
  return work.translationAttentionStage &&
    work.translationAttentionVersionNumber ? (
    <Badge tone="warning" dot>
      {stageLabels[work.translationAttentionStage]}需关注 · 版本
      {work.translationAttentionVersionNumber}
    </Badge>
  ) : null;
}

export function Toolbar({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <Surface className={`workspace-toolbar ${className}`} variant="soft">
      {children}
    </Surface>
  );
}
