import { stageLabels } from "./work-actions";
import { invalidateWorkViews } from "./work-cache";
import { PageClaimControl } from "./PageClaimControl";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount } from "../account/account-context";
import { stageClaimAccess } from "./work-views";
import { Link } from "react-router";
import { Button } from "../../components/ui";
import { client, queryClient, unwrap } from "../account/api";
import { Feedback } from "../account/forms";
import { useAction } from "../account/use-action";
import {
  type Work,
  type WorkDetail,
  type CoordinatedStage,
} from "./workspace-data";

export function PersonalWorkActions({
  work,
  view,
}: {
  work: Work;
  view: "todo" | "recommended";
}) {
  const action = useAction();
  const [choose, setChoose] = useState<"translate" | "typeset" | null>(null);
  async function claim(stage: CoordinatedStage) {
    if (work.collaborationMode === "multi" && stage !== "proofread") {
      setChoose(stage);
      return;
    }
    await action.run(async () => {
      try {
        await unwrap(
          await client.POST("/api/works/{id}/stages/claim", {
            params: { path: { id: work.id } },
            body: {
              stage,
              expectedRevision: work.revision,
              idempotencyKey: crypto.randomUUID(),
            },
          }),
        );
        action.setSuccess(
          `${stageLabels[stage]}已认领${work.personalTasks?.find((task) => task.stage === stage)?.readyToStart ? "" : "，等待上游完成"}`,
        );
      } finally {
        // Concurrent claims and qualification changes also refresh discovery.
        await invalidateWorkViews(work.id);
      }
    });
  }
  return (
    <div className="workspace-personal-actions">
      {work.personalTasks?.map((task) => (
        <div key={task.stage}>
          {view === "recommended" ? (
            <Button
              size="sm"
              variant="secondary"
              loading={action.busy}
              disabled={choose !== null}
              onClick={() => void claim(task.stage)}
            >
              {work.collaborationMode === "multi" && task.stage !== "proofread"
                ? "选页接取"
                : "接取"}
              {stageLabels[task.stage]}
              {task.readyToStart ? "" : " · 上游未完成"}
            </Button>
          ) : (
            <Link
              className="ui-button ui-button--secondary ui-button--sm"
              to={
                task.stage === "typeset"
                  ? `/works/${work.id}#typeset-output`
                  : `/works/${work.id}/editor`
              }
            >
              {task.stage === "typeset"
                ? "嵌字交接与成图"
                : `进入${stageLabels[task.stage]}工作区`}
            </Link>
          )}

          {task.contributionCurrent && <small>分工已完成，待阶段提交</small>}
        </div>
      ))}
      {choose && (
        <RecommendedPageClaim
          workId={work.id}
          stage={choose}
          onUpdated={(updated) => {
            queryClient.setQueryData(["work", work.id], updated);
            action.setSuccess("页码认领已更新");
          }}
          onDismiss={() => setChoose(null)}
        />
      )}
      <Feedback error={action.error} success={action.success} />
    </div>
  );
}

function RecommendedPageClaim({
  workId,
  stage,
  onUpdated,
  onDismiss,
}: {
  workId: string;
  stage: "translate" | "typeset";
  onUpdated: (work: WorkDetail) => void;
  onDismiss: () => void;
}) {
  const user = useAccount();
  const detail = useQuery({
    queryKey: ["work", workId],
    refetchOnMount: "always",
    queryFn: async () =>
      unwrap(
        await client.GET("/api/works/{id}", {
          params: { path: { id: workId } },
        }),
      ),
    retry: false,
  });
  if (detail.isError)
    return (
      <div>
        <p role="alert">加载分工失败</p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => void detail.refetch()}
        >
          重试
        </Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          关闭
        </Button>
      </div>
    );
  if (!detail.isFetchedAfterMount || !detail.data)
    return (
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        取消加载分工
      </Button>
    );
  const work = detail.data;
  const canClaim =
    work.collaborationMode === "multi" &&
    stageClaimAccess(user, work, stage).canClaim;
  return (
    <PageClaimControl
      work={work}
      stage={stage}
      canClaim={canClaim}
      onUpdated={onUpdated}
      onDismiss={onDismiss}
    >
      {!canClaim && <p role="status">分工或接取条件已变化，请刷新推荐列表。</p>}
    </PageClaimControl>
  );
}
