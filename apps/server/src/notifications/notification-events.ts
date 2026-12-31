import { MAX_WORK_PAGES } from "../workflow/page-limits.js";
import { createHash } from "node:crypto";
import {
  WorkStage,
  WorkflowStatus,
  ReviewStatus,
} from "../generated/prisma/enums.js";
import type {
  NotificationEventInput,
  NotificationEventType,
  NormalizedNotificationEvent,
  NotificationWorkEventType,
} from "./notifications.contracts.js";

export const NOTIFICATION_EVENT_TYPES: readonly {
  type: NotificationEventType;
  label: string;
}[] = Object.freeze([
  { type: "imported", label: "作品已入库" },
  { type: "stage_joined", label: "制作任务已接取" },
  { type: "stage_started", label: "制作已开始" },
  { type: "typeset_handoff_started", label: "嵌字交接已开始" },
  { type: "stage_left", label: "制作参与已退出" },
  { type: "stage_assignment_updated", label: "页码分工已调整" },
  { type: "stage_submitted", label: "制作成果已提交" },
  { type: "proofreading_skipped", label: "已跳过校对" },
  { type: "stage_submission_cancelled", label: "制作成果提交已撤回" },
  { type: "review_opened", label: "制作已暂停，原作内容待确认" },
  { type: "review_withdrawn", label: "已撤销内容审核申请，继续制作" },
  { type: "review_resumed", label: "已确认继续制作" },
  { type: "archived", label: "作品已归档" },
  { type: "restored", label: "作品已恢复" },
  { type: "publish_confirmed", label: "发布已确认" },
  { type: "metadata_updated", label: "作品资料已保存" },
  { type: "collaboration_mode_updated", label: "协作模式已调整" },
  { type: "stage_credit_updated", label: "署名已更新" },
  { type: "stage_contribution_completed", label: "个人贡献已完成" },
  { type: "translation_imported", label: "译文已导入" },
  { type: "typeset_version_uploaded", label: "成图版本已上传" },
  { type: "typeset_version_selected", label: "成图版本已选用" },
  { type: "typeset_version_deleted", label: "成图版本已删除" },
  { type: "typeset_version_restored", label: "成图版本已恢复" },
  { type: "notification.test", label: "通知测试" },
]);
export const NOTIFICATION_EVENT_KEYS: readonly NotificationWorkEventType[] =
  Object.freeze(
    NOTIFICATION_EVENT_TYPES.map((item) => item.type).filter(
      (type): type is NotificationWorkEventType => type !== "notification.test",
    ),
  );
const labels = new Map(
  NOTIFICATION_EVENT_TYPES.map((item) => [item.type, item.label]),
);
// The version-1 renderer is a separate immutable compatibility format. Catalog
// copy changes must not rewrite a legacy receipt's first rendered body.
const legacyLabels = new Map<NotificationEventType, string>([
  ["imported", "已导入"],
  ["stage_joined", "已加入阶段"],
  ["stage_started", "已开始阶段"],
  ["typeset_handoff_started", "已开始嵌字交接"],
  ["stage_left", "已退出阶段"],
  ["stage_assignment_updated", "阶段分工已调整"],
  ["stage_submitted", "阶段已提交"],
  ["proofreading_skipped", "已跳过校对"],
  ["stage_submission_cancelled", "阶段提交已撤销"],
  ["review_opened", "审核已开启"],
  ["review_withdrawn", "审核已撤回"],
  ["review_resumed", "审核已恢复"],
  ["archived", "已归档"],
  ["restored", "已恢复"],
  ["publish_confirmed", "发布已确认"],
  ["metadata_updated", "作品资料已更新"],
  ["collaboration_mode_updated", "协作模式已调整"],
  ["stage_credit_updated", "阶段署名已更新"],
  ["stage_contribution_completed", "个人贡献已完成"],
  ["translation_imported", "译文已导入"],
  ["typeset_version_uploaded", "成图版本已上传"],
  ["typeset_version_selected", "成图版本已选用"],
  ["typeset_version_deleted", "成图版本已删除"],
  ["typeset_version_restored", "成图版本已恢复"],
  ["notification.test", "通知测试"],
]);
const stageLabels: Record<WorkStage, string> = {
  [WorkStage.translate]: "翻译",
  [WorkStage.proofread]: "校对",
  [WorkStage.typeset]: "嵌字",
  [WorkStage.publish]: "发布",
};
const workflowLabels: Record<WorkflowStatus, string> = {
  [WorkflowStatus.pending_translate]: "待翻译",
  [WorkflowStatus.translating]: "翻译中",
  [WorkflowStatus.pending_proofread]: "待校对",
  [WorkflowStatus.proofreading]: "校对中",
  [WorkflowStatus.pending_typeset]: "待嵌字",
  [WorkflowStatus.typesetting]: "嵌字中",
  [WorkflowStatus.pending_publish]: "待发布",
  [WorkflowStatus.published]: "已发布",
  [WorkflowStatus.archived]: "已归档",
};
const reviewLabels: Record<ReviewStatus, string> = {
  [ReviewStatus.normal]: "正常",
  [ReviewStatus.needs_review]: "待审核",
  [ReviewStatus.blocked]: "阻塞",
};
const stages = new Set<string>(Object.values(WorkStage));
const workflowStatuses = new Set<string>(Object.values(WorkflowStatus));
const reviewStatuses = new Set<string>(Object.values(ReviewStatus));
const safeText = (value: string | null | undefined) =>
  value == null
    ? null
    : [...value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, " ").trim()]
        .slice(0, 240)
        .join("") || null;

export function normalizeNotificationEvent(
  input: NotificationEventInput,
): NormalizedNotificationEvent {
  if (
    !input ||
    typeof input !== "object" ||
    !(
      input.occurredAt instanceof Date ||
      (typeof input.occurredAt === "string" &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
          input.occurredAt,
        ))
    )
  )
    throw new Error("notification_event_invalid");
  const occurredAt = new Date(input.occurredAt);
  if (
    !labels.has(input.type) ||
    typeof input.eventKey !== "string" ||
    !input.eventKey.trim() ||
    input.eventKey.length > 200 ||
    /\p{Cc}/u.test(input.eventKey) ||
    typeof input.resourceId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      input.resourceId,
    ) ||
    !Number.isInteger(input.aggregateVersion) ||
    input.aggregateVersion < 0 ||
    input.aggregateVersion > 2_147_483_647 ||
    !Number.isInteger(input.ordinal ?? 0) ||
    (input.ordinal ?? 0) < 0 ||
    (input.ordinal ?? 0) > 2_147_483_647 ||
    !Number.isFinite(occurredAt.getTime()) ||
    (input.workNumber != null &&
      (!Number.isInteger(input.workNumber) ||
        input.workNumber < 1 ||
        input.workNumber > 2_147_483_647)) ||
    (input.stage !== undefined && !stages.has(input.stage)) ||
    (input.addedProofreader !== undefined &&
      (input.type !== "stage_joined" ||
        input.stage !== "proofread" ||
        typeof input.addedProofreader !== "string" ||
        !safeText(input.addedProofreader))) ||
    (input.affectedPageNumbers !== undefined &&
      (!input.materialChange ||
        !Array.isArray(input.affectedPageNumbers) ||
        input.affectedPageNumbers.length > MAX_WORK_PAGES ||
        input.affectedPageNumbers.some(
          (n) => !Number.isSafeInteger(n) || n < 1 || n > 2147483647,
        ))) ||
    (input.affectsSupplement !== undefined &&
      (input.materialChange !== "typeset" ||
        input.affectsSupplement !== true)) ||
    (input.materialChange !== undefined &&
      !(
        (input.materialChange === "source" &&
          input.type === "metadata_updated") ||
        (input.materialChange === "typeset" &&
          input.type === "typeset_version_uploaded")
      )) ||
    (input.participationKind !== undefined &&
      (input.type !== "stage_joined" ||
        !["claim", "join"].includes(input.participationKind))) ||
    [input.fromWorkflowStatus, input.toWorkflowStatus].some(
      (value) => value !== undefined && !workflowStatuses.has(value),
    ) ||
    [input.fromReviewStatus, input.toReviewStatus].some(
      (value) => value !== undefined && !reviewStatuses.has(value),
    ) ||
    [input.title, input.authorName, input.actorName].some(
      (value) => value != null && typeof value !== "string",
    )
  ) {
    throw new Error("notification_event_invalid");
  }
  return {
    eventKey: input.eventKey,
    type: input.type,
    resourceId: input.resourceId.toLowerCase(),
    aggregateVersion: input.aggregateVersion,
    ordinal: input.ordinal ?? 0,
    occurredAt,
    snapshot: {
      workNumber: input.workNumber ?? null,
      title: safeText(input.title),
      authorName: safeText(input.authorName),
      actorName: safeText(input.actorName),
      ...(input.metadataOrigin !== undefined && {
        metadataOrigin: input.metadataOrigin,
        metadataObservedAt: input.metadataObservedAt,
      }),
      ...(input.stage !== undefined && { stage: input.stage }),
      ...(input.fromWorkflowStatus !== undefined && {
        fromWorkflowStatus: input.fromWorkflowStatus,
      }),
      ...(input.toWorkflowStatus !== undefined && {
        toWorkflowStatus: input.toWorkflowStatus,
      }),
      ...(input.fromReviewStatus !== undefined && {
        fromReviewStatus: input.fromReviewStatus,
      }),
      ...(input.toReviewStatus !== undefined && {
        toReviewStatus: input.toReviewStatus,
      }),
      ...(input.addedProofreader && {
        addedProofreader: safeText(input.addedProofreader)!,
      }),
      ...(input.materialChange && { materialChange: input.materialChange }),
      ...(input.affectedPageNumbers && {
        affectedPageNumbers: [...new Set(input.affectedPageNumbers)].sort(
          (a, b) => a - b,
        ),
      }),
      ...(input.affectsSupplement && { affectsSupplement: true }),
      ...(input.participationKind !== undefined && {
        participationKind: input.participationKind,
      }),
    },
  };
}

export function notificationPayloadHash(input: NotificationEventInput): string {
  return createHash("sha256")
    .update(JSON.stringify(normalizeNotificationEvent(input)))
    .digest("hex");
}

export function materialChangeMessage(
  snapshot: NormalizedNotificationEvent["snapshot"],
) {
  const pages = snapshot.affectedPageNumbers ?? [];
  const ranges: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    const start = pages[i];
    while (i + 1 < pages.length && pages[i + 1] === pages[i] + 1) i++;
    ranges.push(start === pages[i] ? String(start) : `${start}–${pages[i]}`);
  }
  // Preserve all pages in the snapshot. A sparse set can exceed the entire message budget.
  const pageText = ranges.join("、");
  const scope = [
    pageText.length > 160
      ? `共 ${pages.length} 页`
      : pageText
        ? `第${pageText}页`
        : "",
    snapshot.affectsSupplement ? "补充图" : "",
  ]
    .filter(Boolean)
    .join("及");
  const label = scope ? `（${scope}）` : "";
  return snapshot.materialChange === "source"
    ? `原图材料已更新${label}，请刷新查看`
    : `成图已更新${label}，请重新查看或下载`;
}

/** Version 1 is deliberately fixed; arbitrary business detail and templates are never accepted. */
export function renderNotificationMessage(
  event: NormalizedNotificationEvent,
  options: {
    includeDetails: boolean;
    siteUrl?: string;
    historicalReplay?: boolean;
    synthetic?: boolean;
  },
): string {
  const lines = [
    options.historicalReplay ? "【Comiku 历史补发】" : "【Comiku 通知】",
    `${event.snapshot.workNumber == null ? "通知" : `#${event.snapshot.workNumber}`} · ${legacyLabels.get(event.type) ?? "事件"}`,
    `发生时间：${event.occurredAt.toISOString()}`,
  ];
  const snapshot = event.snapshot;
  if (snapshot.addedProofreader)
    lines.push(
      options.includeDetails
        ? `已添加校对：${snapshot.addedProofreader}`
        : "已添加校对成员",
    );
  if (snapshot.materialChange) lines.push(materialChangeMessage(snapshot));
  if (snapshot.stage) lines.push(`职责：${stageLabels[snapshot.stage]}`);
  const transition = <T extends string>(
    from: T | undefined,
    to: T | undefined,
    names: Record<T, string>,
  ) =>
    from && to
      ? `${names[from]} → ${names[to]}`
      : to
        ? names[to]
        : from
          ? `此前为${names[from]}`
          : null;
  const workflow = transition(
    snapshot.fromWorkflowStatus,
    snapshot.toWorkflowStatus,
    workflowLabels,
  );
  const review = transition(
    snapshot.fromReviewStatus,
    snapshot.toReviewStatus,
    reviewLabels,
  );
  if (workflow) lines.push(`流程：${workflow}`);
  if (review) lines.push(`审核：${review}`);
  const details: string[] = [];
  if (options.includeDetails) {
    if (event.snapshot.title)
      details.push(`标题：${safeText(event.snapshot.title)}`);
    if (event.snapshot.authorName)
      details.push(`作者：${safeText(event.snapshot.authorName)}`);
    if (event.snapshot.actorName)
      details.push(`操作：${safeText(event.snapshot.actorName)}`);
  }
  let base = "";
  if (options.siteUrl) {
    const parsed = new URL(options.siteUrl);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    )
      throw new Error("notification_site_url_invalid");
    base = parsed.origin + parsed.pathname.replace(/\/$/, "");
  }
  const link =
    event.type === "notification.test"
      ? "连接测试消息，不对应真实作品"
      : options.synthetic
        ? "示例消息，不对应真实作品"
        : `登录后查看：${base}/works/${encodeURIComponent(event.resourceId)}`;
  const fixedLength = [...[...lines, link].join("\n")].length;
  if (fixedLength > 1000) throw new Error("notification_message_too_long");
  // Preserve every historical fact and the complete URL; only optional personal details spend the remaining budget.
  const detailBudget = 1000 - fixedLength - 1;
  if (details.length && detailBudget > 0) {
    const detailText = [...details.join("\n")];
    const suffix = ".".repeat(Math.min(3, detailBudget));
    lines.push(
      detailText.length <= detailBudget
        ? detailText.join("")
        : detailText.slice(0, detailBudget - suffix.length).join("") + suffix,
    );
  }
  return [...lines, link].join("\n");
}

export function notificationPreview(
  type: NotificationEventType,
  includeDetails: boolean,
  siteUrl?: string,
): string {
  return renderNotificationMessage(notificationPreviewEvent(type), {
    includeDetails,
    siteUrl,
    synthetic: true,
  });
}

export function notificationPreviewEvent(
  type: NotificationEventType,
  stage?: WorkStage,
  missingMetadata = false,
): NormalizedNotificationEvent {
  // Synthetic examples only; producers remain responsible for the real historical facts.
  const history: Partial<NotificationEventInput> =
    type === "review_opened"
      ? {
          fromReviewStatus: ReviewStatus.normal,
          toReviewStatus: ReviewStatus.needs_review,
        }
      : type === "review_withdrawn" || type === "review_resumed"
        ? {
            fromReviewStatus: ReviewStatus.needs_review,
            toReviewStatus: ReviewStatus.normal,
          }
        : type === "archived"
          ? {
              fromWorkflowStatus: WorkflowStatus.translating,
              toWorkflowStatus: WorkflowStatus.archived,
            }
          : type === "restored"
            ? {
                fromWorkflowStatus: WorkflowStatus.archived,
                toWorkflowStatus: WorkflowStatus.translating,
              }
            : type === "publish_confirmed"
              ? {
                  stage: WorkStage.publish,
                  fromWorkflowStatus: WorkflowStatus.pending_publish,
                  toWorkflowStatus: WorkflowStatus.published,
                }
              : type === "proofreading_skipped"
                ? {
                    stage: WorkStage.proofread,
                    fromWorkflowStatus: WorkflowStatus.pending_proofread,
                    toWorkflowStatus: WorkflowStatus.pending_typeset,
                  }
                : type === "stage_submitted"
                  ? {
                      stage: WorkStage.translate,
                      fromWorkflowStatus: WorkflowStatus.translating,
                      toWorkflowStatus: WorkflowStatus.pending_proofread,
                    }
                  : type === "stage_submission_cancelled"
                    ? {
                        stage: WorkStage.translate,
                        fromWorkflowStatus: WorkflowStatus.pending_proofread,
                        toWorkflowStatus: WorkflowStatus.translating,
                      }
                    : type === "stage_started"
                      ? {
                          stage: WorkStage.translate,
                          fromWorkflowStatus: WorkflowStatus.pending_translate,
                          toWorkflowStatus: WorkflowStatus.translating,
                        }
                      : type === "typeset_handoff_started"
                        ? {
                            stage: WorkStage.typeset,
                            fromWorkflowStatus: WorkflowStatus.pending_typeset,
                            toWorkflowStatus: WorkflowStatus.typesetting,
                          }
                        : type === "stage_joined" ||
                            type === "stage_left" ||
                            type === "stage_assignment_updated"
                          ? { stage: WorkStage.translate }
                          : type === "imported"
                            ? {
                                toWorkflowStatus:
                                  WorkflowStatus.pending_translate,
                              }
                            : {};
  if (type.startsWith("typeset_version_")) history.stage = WorkStage.typeset;
  if (type === "translation_imported")
    history.stage = stage ?? WorkStage.translate;
  if (
    type === "stage_credit_updated" ||
    type === "stage_contribution_completed"
  )
    history.stage = WorkStage.translate;
  if (stage && type.startsWith("stage_")) {
    history.stage = stage;
    const states = {
      translate: [
        WorkflowStatus.pending_translate,
        WorkflowStatus.translating,
        WorkflowStatus.pending_proofread,
      ],
      proofread: [
        WorkflowStatus.pending_proofread,
        WorkflowStatus.proofreading,
        WorkflowStatus.pending_typeset,
      ],
      typeset: [
        WorkflowStatus.pending_typeset,
        WorkflowStatus.typesetting,
        WorkflowStatus.pending_publish,
      ],
      publish: [
        WorkflowStatus.pending_publish,
        WorkflowStatus.pending_publish,
        WorkflowStatus.published,
      ],
    }[stage];
    if (type === "stage_submitted") {
      history.fromWorkflowStatus = states[1];
      history.toWorkflowStatus = states[2];
    }
    if (type === "stage_submission_cancelled") {
      history.fromWorkflowStatus = states[2];
      history.toWorkflowStatus = states[1];
    }
    if (type === "stage_started") {
      history.fromWorkflowStatus = states[0];
      history.toWorkflowStatus = states[1];
    }
  }
  return normalizeNotificationEvent({
    eventKey: "preview",
    type,
    resourceId: "00000000-0000-4000-8000-000000000001",
    aggregateVersion: 1,
    occurredAt: "2026-01-01T00:00:00.000Z",
    workNumber: 1001,
    ...(type === "stage_joined" && { participationKind: "claim" }),
    ...(missingMetadata
      ? {}
      : {
          title: "合成预览作品",
          authorName: "预览作者",
          actorName: "预览成员",
        }),
    ...history,
  });
}
