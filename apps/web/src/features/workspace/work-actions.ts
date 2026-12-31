import type { components } from "@comiku/api-client";
import { pageRanges } from "../../lib/page-ranges";
import { workflowLabels } from "./work-status";
import { currentWorkStage } from "./work-views";

type WorkEventAction = components["schemas"]["WorkEventAction"];
type WorkStage = components["schemas"]["WorkStage"];
type WorkEvent = components["schemas"]["WorkEventDto"];
type Work = components["schemas"]["WorkDetailDto"];

export const eventLabels: Record<WorkEventAction, string> = {
  imported: "导入作品",
  metadata_updated: "更新信息",
  collaboration_mode_updated: "更新协作模式",
  stage_joined: "加入阶段",
  stage_assigned: "指派负责人",
  stage_credit_updated: "更新作品署名",
  stage_assignment_updated: "更新页码分工",
  stage_contribution_completed: "完成本人分工",
  stage_left: "取消参与",
  stage_started: "开始制作",
  stage_submitted: "提交阶段",
  stage_submission_cancelled: "撤回阶段提交",
  proofreading_skipped: "跳过校对",
  translation_revision_submitted: "提交译文修订",
  translation_imported: "导入 LabelPlus",
  typeset_handoff_started: "开始嵌字交接",
  typeset_version_uploaded: "上传成图版本",
  typeset_version_selected: "切换当前成图",
  typeset_version_deleted: "删除成图版本",
  typeset_version_restored: "恢复成图版本",
  publish_confirmed: "确认发布",
  review_opened: "发起内容审核",
  review_withdrawn: "撤销审核请求",
  review_resumed: "恢复流程",
  review_revised: "退回修改",
  review_kept_pending: "继续等待",
  review_blocked: "标记阻塞（历史）",
  review_revision_joined: "本人加入内容修订",
  review_revision_left: "退出本轮修订",
  review_revision_pages_updated: "更新修订分工",
  review_revision_contribution_completed: "确认修订分工完成",
  review_revision_completed: "无变化结束修订",
  typeset_version_reviewed: "成图适配新文本复核",
  archived: "归档作品",
  restored: "恢复作品",
};
export const stageLabels: Record<WorkStage, string> = {
  translate: "翻译",
  proofread: "校对",
  typeset: "嵌字",
  publish: "发布",
};

export function primaryWorkEntry(
  work: Pick<Work, "id" | "workflowStatus">,
  operator: boolean,
) {
  const stage = currentWorkStage(work.workflowStatus);
  if (stage === "translate" || stage === "proofread")
    return {
      label: `进入${stageLabels[stage]}工作区`,
      target: `/works/${work.id}/editor`,
    };
  if (stage === "typeset")
    return { label: "嵌字交接与成图", target: "#typeset-output" };
  if (stage === "publish")
    return operator
      ? { label: "整理发布", target: "#publishing" }
      : { label: "查看成图", target: "#typeset-output" };
  return { label: "查看历史", target: "#work-events" };
}

export function actionLabel(
  event: Pick<WorkEvent, "action"> & {
    stage?: WorkStage | null;
    detail?: object;
  },
) {
  const detail = event.detail;
  const stage =
    event.stage ??
    (detail && typeof detail === "object" && "stage" in detail
      ? detail.stage
      : null);
  const label =
    typeof stage === "string" && Object.hasOwn(stageLabels, stage)
      ? stageLabels[stage as WorkStage]
      : null;
  if (label) {
    switch (event.action) {
      case "stage_started":
        return `开始${label}`;
      case "stage_submitted":
        return `提交${label}`;
      case "stage_joined":
        return `认领${label}`;
      case "stage_assigned":
        return `指派${label}负责人`;
      case "stage_assignment_updated":
        return `调整${label}分工`;
      case "stage_left":
        return `退出${label}`;
      case "stage_credit_updated":
        return `更新${label}署名`;
      case "stage_submission_cancelled":
        return `撤回${label}提交`;
      case "stage_contribution_completed":
        return `完成本人${label}分工`;
    }
  }
  return eventLabels[event.action] ?? "作品更新";
}

export function workEventTitle(
  event: WorkEvent,
  pages: ReadonlyMap<string, number>,
) {
  const parts = [actionLabel(event)];
  const detail = (event.detail ?? {}) as Record<string, unknown>;
  const pageList = (ids: unknown) =>
    Array.isArray(ids)
      ? pageRanges(
          ids.flatMap((id) =>
            typeof id === "string" && pages.has(id) ? [pages.get(id)!] : [],
          ),
        )
      : "";
  const released = pageList(detail.clearedImageIds);
  const numbers = Array.isArray(detail.affectedPageNumbers)
    ? detail.affectedPageNumbers
    : [detail.pageNumber];
  const affected =
    pageList(detail.imageIds ?? detail.pageIds) ||
    pageRanges(
      numbers.filter(
        (n): n is number =>
          typeof n === "number" && Number.isSafeInteger(n) && n > 0,
      ),
    );
  if (released) parts.push(`退回第 ${released} 页`);
  if (affected)
    parts.push(
      `${event.action === "stage_assignment_updated" ? "负责" : ""}第 ${affected} 页`,
    );
  if (
    event.toWorkflowStatus &&
    event.fromWorkflowStatus &&
    event.toWorkflowStatus !== event.fromWorkflowStatus
  )
    parts.push(`进入${workflowLabels[event.toWorkflowStatus]}`);
  else if (
    event.action === "stage_submitted" &&
    event.toWorkflowStatus &&
    ["translating", "typesetting"].includes(event.toWorkflowStatus)
  )
    parts.push("全作未交齐");
  return parts.join(" · ");
}
