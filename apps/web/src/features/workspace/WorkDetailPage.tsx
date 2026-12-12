import { primaryWorkEntry, stageLabels, workEventTitle } from "./work-actions";
import { invalidateWorkViews } from "./work-cache";
import { useConfirmation } from "../../components/use-confirmation";
import {
  CollaborationModePreview,
  type RetainedPages,
} from "./CollaborationModePreview";
import { SourceHdReplacement } from "./SourceHdReplacement";
import { TypesetCollaborationPanel } from "./TypesetCollaborationPanel";
import { PageClaimControl } from "./PageClaimControl";
import { AddProofreader } from "./AddProofreader";
import { PublishedStageCredit, StageMemberSummary } from "./StageMemberSummary";
import {
  workPageAssignments,
  translationReleaseHeads,
  pageNumbers,
  releaseSupplements,
} from "./page-workflow";
import { WorkSeriesAssociation } from "./WorkSeriesAssociation";
import { workflowLabels } from "./work-status";
import { WorkSourceRecord } from "./WorkSourceRecord";
import { downloadPrepared } from "./transfers-api";
import { refreshReviewViews } from "./review-cache";
import { refreshTypesetWork } from "./typeset-batch-api";
import { MemberAvatar } from "../account/MemberAvatar";
import { useLayoutEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ArrowDown,
  Download,
  ExternalLink,
  ScanText,
} from "lucide-react";
import { Link, useLocation, useParams } from "react-router";
import { SkipProofreadingButton } from "./SkipProofreadingButton";
import { Badge, Button, Surface, TextField } from "../../components/ui";
import { sourceLanguageLabels } from "./author-labels";
import { useAccount } from "../account/account-context";
import { client, queryClient, unwrap } from "../account/api";
import { Feedback, SectionHeading } from "../account/forms";
import { useAction } from "../account/use-action";
import { deleteTranslationDraft } from "../editor/draft-storage";
import { ReviewRequestActions } from "./ReviewRequestActions";
import {
  canHandleStage,
  currentWorkStage as currentStage,
  stageClaimAccess,
} from "./work-views";
import {
  type WorkDetail,
  workDisplayTitle,
  coordinationStages,
  type CoordinatedStage,
  dateTime,
  useApiQuery,
} from "./workspace-data";
import {
  PageState,
  PermissionGate,
  WorkflowBadge,
  ReviewBadge,
  TranslationAttentionBadge,
} from "./WorkspaceShared";
import { PageAssignmentEditor } from "./PageAssignmentEditor";
import { TypesetVersionPanel } from "./TypesetVersionPanel";
import { PublishingPanel } from "./PublishingPanel";
import { WorkImage } from "./WorkImage";

export function WorkDetailPage() {
  const { id = "" } = useParams();
  const user = useAccount();
  const action = useAction();
  const [reason, setReason] = useState("");
  const [handoffNotice, setHandoffNotice] = useState<{
    id: string;
    error?: string;
    success?: string;
  }>();
  const handoffFeedback = handoffNotice?.id === id && (
    <Feedback error={handoffNotice.error} success={handoffNotice.success} />
  );
  const [temporaryCredits, setTemporaryCredits] = useState<
    Record<string, string>
  >({});
  const query = useApiQuery(["work", id], async () =>
    unwrap(await client.GET("/api/works/{id}", { params: { path: { id } } })),
  );
  const { hash } = useLocation();
  const imageNumbers = useMemo(
    () => new Map(query.data?.images?.map((image, i) => [image.id, i + 1])),
    [query.data?.images],
  );
  useLayoutEffect(() => {
    if (!id || query.data?.id !== id) return;
    if (!hash && document.scrollingElement)
      document.scrollingElement.scrollTop = 0;
    if (["#typeset-output", "#publishing", "#work-events"].includes(hash))
      document
        .getElementById(hash.slice(1))
        ?.scrollIntoView?.({ block: "start" });
  }, [id, query.data?.id, hash]);
  const confirmation = useConfirmation([
    id,
    query.data?.revision,
    user,
    action.busy,
  ]);
  function discardEditorCache() {
    queryClient.removeQueries({
      queryKey: ["translation-editor", id],
      exact: true,
    });
  }
  async function claimStage(work: WorkDetail, stage: CoordinatedStage) {
    await action.run(async () => {
      const updated = await unwrap(
        await client.POST("/api/works/{id}/stages/claim", {
          params: { path: { id } },
          body: {
            expectedRevision: work.revision,
            idempotencyKey: crypto.randomUUID(),
            stage,
          },
        }),
      );
      queryClient.setQueryData(["work", id], updated);
      discardEditorCache();
      await invalidateWorkViews();
      action.setSuccess(`已认领${stageLabels[stage]}职责`);
    });
  }
  async function updateStageCredit(
    work: WorkDetail,
    participant: WorkDetail["participants"][number],
    stage: CoordinatedStage,
  ) {
    await action.run(async () => {
      const creditName = (
        temporaryCredits[participant.id] ??
        participant.workCreditName ??
        ""
      ).trim();
      const updated = await unwrap(
        await client.PATCH("/api/works/{id}/stages/credit", {
          params: { path: { id } },
          body: {
            expectedRevision: work.revision,
            idempotencyKey: crypto.randomUUID(),
            stage,
            creditName: creditName || null,
          },
        }),
      );
      queryClient.setQueryData(["work", id], updated);
      await invalidateWorkViews();
      action.setSuccess(
        creditName
          ? `${stageLabels[stage]}署名已保存`
          : `${stageLabels[stage]}已恢复使用成员昵称署名`,
      );
    });
  }
  async function updateMetadata(
    event: FormEvent<HTMLFormElement>,
    work: WorkDetail,
  ) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title") ?? "").trim();
    await action.run(async () => {
      if (!title) throw new Error("请填写作品标题后保存");
      const updated = await unwrap(
        await client.PATCH("/api/works/{id}", {
          params: { path: { id: work.id } },
          body: {
            title,
            expectedRevision: work.revision,
            idempotencyKey: crypto.randomUUID(),
          },
        }),
      );
      queryClient.setQueryData(["work", id], updated);
      await invalidateWorkViews();
      action.setSuccess("作品信息已保存");
    });
  }
  async function leaveStage(work: WorkDetail, stage: CoordinatedStage) {
    const activeCount = work.participants.filter(
      (participant) =>
        participant.stage === stage &&
        !participant.submittedAt &&
        !participant.leftAt,
    ).length;
    const released = workPageAssignments(work)
      .filter((page) => page.stage === stage && page.userId === user.id)
      .map((page) => page.workImageId);
    let supplements: Awaited<ReturnType<typeof releaseSupplements>> = [];
    try {
      if (stage === "typeset")
        supplements = await releaseSupplements(
          work.id,
          work.participants.find(
            (person) =>
              person.stage === "typeset" &&
              person.userId === user.id &&
              !person.leftAt,
          )?.id,
        );
    } catch (error) {
      await action.run(async () => {
        throw error;
      });
      return;
    }
    const warning =
      stage === "proofread"
        ? activeCount === 1
          ? "你是最后一名校对。退出将放弃本轮校对稿并恢复正式翻译基线。"
          : "退出校对后将保留其他校对当前处理内容。"
        : `第 ${pageNumbers(work, released)} 页：取消认领将清空这些页的当前${stage === "typeset" ? "成图" : "翻译内容"}和提交。历史版本保留。`;
    if (
      !(await confirmation.confirm({
        title: `取消${stageLabels[stage]}接取？`,
        description:
          warning +
          (supplements.length
            ? ` 同时清空补充图：${supplements.map((draft) => draft.sourceName).join("、")}。`
            : ""),
        confirmLabel: "取消接取",
        danger: true,
      }))
    )
      return;
    await action.run(async () => {
      const updated = await unwrap(
        await client.POST("/api/works/{id}/stages/leave", {
          params: { path: { id } },
          body: {
            expectedRevision: work.revision,
            idempotencyKey: crypto.randomUUID(),
            stage,
            confirmClearDraft: stage !== "proofread" || activeCount === 1,
            impactImageIds: released,
            ...(stage === "translate" && {
              impactTranslationHeads: translationReleaseHeads(work, released),
            }),
            ...(stage === "proofread" && {
              proofreadDraftStamp: work.proofreadDraftStamp,
            }),
            impactSupplementIds: supplements.map((draft) => draft.id),
          },
        }),
      );
      queryClient.setQueryData(["work", id], updated);
      discardEditorCache();
      await deleteTranslationDraft(user.id, id).catch(() => undefined);
      await invalidateWorkViews();
      action.setSuccess(`已取消${stageLabels[stage]}职责`);
    });
  }
  async function updateCollaboration(work: WorkDetail) {
    const next: "single" | "multi" =
      work.collaborationMode === "single" ? "multi" : "single";
    const facts = work as WorkDetail & {
      hasProductionProgress?: boolean;
      collaborationMigrationIssue?: string | null;
    };
    if (next === "single" && facts.hasProductionProgress) {
      await action.run(async () => {
        throw new Error(
          "作品已有工作进展，不能切回单人模式。可由一人认领全部空闲页继续完成。",
        );
      });
      return;
    }
    if (facts.collaborationMigrationIssue) {
      await action.run(async () => {
        throw new Error(facts.collaborationMigrationIssue!);
      });
      return;
    }
    const pages = workPageAssignments(work);
    const retained: RetainedPages = {
      translate: new Set(
        pages
          .filter((page) => page.stage === "translate")
          .map((page) => page.workImageId),
      ),
      typeset: new Set(
        pages
          .filter((page) => page.stage === "typeset")
          .map((page) => page.workImageId),
      ),
    };
    if (
      !(await confirmation.confirm({
        title: next === "multi" ? "开启多人协作？" : "切回单人模式？",
        description:
          next === "multi"
            ? "请按原负责人的明确选择保留页码。未保留页将清空当前稿件并释放认领；选择保留不等于提交。"
            : "仅从未开工的作品可回切。各岗位保留最早加入的合格成员并由其负责全部原稿页。",
        ...(next === "multi" && {
          details: <CollaborationModePreview work={work} retained={retained} />,
        }),
        confirmLabel: next === "multi" ? "确认范围并开启" : "切回单人模式",
        danger: next === "multi",
      }))
    )
      return;
    let supplements: Awaited<ReturnType<typeof releaseSupplements>> = [];
    if (next === "multi" && retained.typeset.size === 0) {
      try {
        supplements = await releaseSupplements(
          work.id,
          work.participants.find(
            (person) => person.stage === "typeset" && !person.leftAt,
          )?.id,
        );
      } catch (error) {
        await action.run(async () => {
          throw error;
        });
        return;
      }
      if (
        supplements.length &&
        !(await confirmation.confirm({
          title: "同时清空补充图？",
          description: `放弃全部嵌字页还会清空补充图：${supplements.map((draft) => draft.sourceName).join("、")}。`,
          confirmLabel: "清空并转换",
          danger: true,
        }))
      )
        return;
    }
    const cleared = [
      ...new Set(
        pages
          .filter(
            (page) =>
              (page.stage === "translate" || page.stage === "typeset") &&
              !retained[page.stage].has(page.workImageId),
          )
          .map((page) => page.workImageId),
      ),
    ];
    await action.run(async () => {
      const body = {
        collaborationMode: next,
        expectedRevision: work.revision,
        idempotencyKey: crypto.randomUUID(),
        retainedTranslationImageIds: [...retained.translate],
        retainedTypesetImageIds: [...retained.typeset],
        confirmClearDraft: cleared.length > 0,
        impactImageIds: cleared,
        impactTranslationHeads: translationReleaseHeads(
          work,
          cleared.filter((id) => !retained.translate.has(id)),
        ),
        impactSupplementIds: supplements.map((draft) => draft.id),
      };
      const updated = await unwrap(
        await client.PATCH("/api/works/{id}/collaboration", {
          params: { path: { id } },
          body,
        }),
      );
      queryClient.setQueryData(["work", id], updated);
      discardEditorCache();
      await invalidateWorkViews();
      action.setSuccess(next === "multi" ? "已开启多人协作" : "已切回单人模式");
    });
  }
  async function openReview(work: WorkDetail, event: FormEvent) {
    event.preventDefault();
    await action.run(async () => {
      await unwrap(
        await client.POST("/api/works/{workId}/reviews", {
          params: { path: { workId: id } },
          body: {
            expectedRevision: work.revision,
            idempotencyKey: crypto.randomUUID(),
            reason,
            expectedEditorEpoch: work.editorEpoch,
          },
        }),
      );
      await refreshReviewViews(work.id);
      setReason("");
      action.setSuccess("审核事项已创建");
    });
  }
  function handoffVersion(work: WorkDetail) {
    return work.handoffVersionNumber
      ? `正式译文 v${work.handoffVersionNumber}`
      : "当前正式译文";
  }
  async function downloadTypesetHandoffPackage(
    work: WorkDetail,
    formal: boolean,
  ) {
    if (
      formal &&
      !work.typesetHandoffStartedAt &&
      !(await confirmation.confirm({
        title: "开始嵌字并锁定译文？",
        description: `服务器交付下载地址时将锁定${handoffVersion(work)}。即使之后下载中断，上游也不能撤回提交。只想核对内容，请选择“仅下载检查”。`,
        confirmLabel: "确认开始并下载",
      }))
    )
      return;
    await action.run(async () => {
      setHandoffNotice(undefined);
      let failure = "";
      try {
        await downloadPrepared({
          purpose: "handoff",
          requireCurrentParticipation: formal,
          workId: work.id,
          expectedRevision: work.revision,
          expectedEditorEpoch: work.editorEpoch,
          idempotencyKey: crypto.randomUUID(),
        });
      } catch (error) {
        failure =
          (error instanceof Error && error.message) || "下载失败，请重试。";
      }
      if (formal) {
        // The server can lock the version before the browser receives any bytes.
        await refreshTypesetWork(work.id);
        const latest = queryClient.getQueryState<WorkDetail>(["work", work.id]);
        if (
          failure &&
          (latest?.status !== "success" ||
            !latest.data ||
            latest.fetchStatus !== "idle")
        )
          failure =
            "下载中断，暂时无法确认交接状态。请刷新后检查，再重新下载。";
        else if (failure && latest?.data?.typesetHandoffStartedAt)
          failure = `交接已开始，${handoffVersion(latest.data)} 已锁定。下载中断，请重新下载嵌字交接包。`;
      }
      setHandoffNotice(
        failure
          ? { id: work.id, error: failure }
          : {
              id: work.id,
              success: formal
                ? "嵌字交接包已交付浏览器下载"
                : "检查包已交付浏览器，未变更交接状态",
            },
      );
    });
  }

  return (
    <PermissionGate permission="works:read">
      {confirmation.dialog}
      <Link className="workspace-back" to="/works">
        <ArrowLeft size={16} />
        返回作品
      </Link>
      {query.isError && handoffFeedback}
      <PageState query={query}>
        {(work) => {
          const productionWritable =
            !work.collaborationMigrationIssue &&
            work.reviewStatus === "normal" &&
            work.workflowStatus !== "archived";
          const stage = currentStage(work.workflowStatus);
          const hasHandoffAccess =
            user.roles.some((role) =>
              ["admin", "source", "reviewer"].includes(role),
            ) ||
            work.participants.some(
              (participant) =>
                participant.userId === user.id &&
                ((participant.stage === "translate" &&
                  user.roles.includes("translator")) ||
                  (participant.stage === "proofread" &&
                    user.roles.includes("proofreader")) ||
                  (participant.stage === "typeset" &&
                    user.roles.includes("typesetter"))),
            );
          const hasTypesetParticipation = work.participants.some(
            (participant) =>
              participant.userId === user.id &&
              participant.stage === "typeset" &&
              !participant.leftAt,
          );
          const canStartTypesetHandoff =
            productionWritable &&
            user.roles.includes("typesetter") &&
            work.participants.some(
              (participant) =>
                participant.userId === user.id &&
                participant.stage === "typeset" &&
                !participant.leftAt &&
                !participant.submittedAt,
            );
          const canManageTypesetVersions =
            productionWritable &&
            (user.permissions.includes("works:admin") ||
              (user.roles.includes("typesetter") && hasTypesetParticipation));
          const canUploadTypesetVersion =
            productionWritable &&
            work.workflowStatus === "typesetting" &&
            Boolean(work.typesetHandoffStartedAt) &&
            user.roles.some(
              (role) => role === "typesetter" || role === "admin",
            ) &&
            work.participants.some(
              (participant) =>
                participant.userId === user.id &&
                participant.stage === "typeset" &&
                !participant.submittedAt &&
                !participant.leftAt,
            );
          const latestTypesetSubmittedAt = work.participants
            .filter(
              (participant) =>
                participant.stage === "typeset" &&
                Boolean(participant.submittedAt) &&
                !participant.leftAt,
            )
            .reduce<string | null>(
              (latest, participant) =>
                participant.submittedAt &&
                (!latest || participant.submittedAt > latest)
                  ? participant.submittedAt
                  : latest,
              null,
            );
          const canCancelTypesetSubmission =
            productionWritable &&
            Boolean(latestTypesetSubmittedAt) &&
            canHandleStage(user, "typeset", work.sourceLanguage) &&
            work.participants.some(
              (participant) =>
                participant.userId === user.id &&
                participant.stage === "typeset" &&
                participant.submittedAt === latestTypesetSubmittedAt &&
                !participant.leftAt,
            );
          const canPreparePublishing = user.roles.includes("operator");
          const primary = primaryWorkEntry(work, canPreparePublishing);
          const canConfirmPublication =
            canPreparePublishing && user.permissions.includes("works:publish");
          return (
            <>
              <SectionHeading title={workDisplayTitle(work)}>
                {work.authorName} · {work.imageCount} 页
              </SectionHeading>
              <WorkSeriesAssociation
                workId={work.id}
                authorId={work.authorId}
                canManage={
                  user.permissions.includes("works:metadata") &&
                  (work.workflowStatus !== "archived" ||
                    user.permissions.includes("works:admin"))
                }
              />
              <div className="workspace-page-badges">
                <WorkflowBadge value={work.workflowStatus} />
                <ReviewBadge value={work.reviewStatus} />
                <TranslationAttentionBadge work={work} />
                {work.proofreadingSkipped && (
                  <Badge tone="info">已跳过校对</Badge>
                )}
                <Badge>{sourceLanguageLabels[work.sourceLanguage]}</Badge>
                <Badge
                  tone={work.collaborationMode === "multi" ? "info" : "neutral"}
                >
                  {work.collaborationMode === "multi" ? "多人协作" : "单人模式"}
                </Badge>
                {work.sourcePostUrl && (
                  <a
                    className="workspace-source-link"
                    href={work.sourcePostUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    查看原帖 <ExternalLink size={14} />
                  </a>
                )}
              </div>
              {work.collaborationMigrationIssue && (
                <p role="status" className="workspace-notice">
                  旧作品分工待核对：{work.collaborationMigrationIssue}
                </p>
              )}
              <Feedback error={action.error} success={action.success} />

              <div className="workspace-detail-grid">
                <Surface className="workspace-panel">
                  <div className="workspace-panel-heading workspace-current-work-heading">
                    <div>
                      <h2>当前工作</h2>
                      <p>
                        {stage
                          ? `${stageLabels[stage]}阶段`
                          : workflowLabels[work.workflowStatus]}
                      </p>
                    </div>
                    {primary.target.startsWith("#") ? (
                      <div className="workspace-inline-actions">
                        <Link
                          to={`/works/${work.id}/editor`}
                          className="account-link workspace-editor-entry"
                        >
                          <ScanText size={14} />
                          查看译文
                        </Link>
                        <a
                          className="ui-button ui-button--secondary ui-button--sm"
                          href={primary.target}
                        >
                          <ArrowDown size={14} />
                          {primary.label}
                        </a>
                      </div>
                    ) : (
                      <Link
                        className="account-link workspace-editor-entry"
                        to={primary.target}
                      >
                        <ScanText size={14} />
                        {primary.label}
                      </Link>
                    )}
                  </div>
                  {stage === "publish" && (
                    <p className="workspace-notice">
                      {canPreparePublishing
                        ? "当前成图已经就绪，请在下方整理发布内容并确认发布。"
                        : "当前成图已经就绪，等待运营确认发布。"}
                    </p>
                  )}
                  {productionWritable &&
                    user.permissions.includes("works:metadata") && (
                      <form
                        key={`metadata-${work.revision}`}
                        className="workspace-work-metadata"
                        onSubmit={(event) => void updateMetadata(event, work)}
                      >
                        <TextField
                          label="作品标题"
                          name="title"
                          defaultValue={work.title ?? ""}
                          maxLength={200}
                          placeholder={`#${work.workNumber} · 待定标题`}
                          required
                        />
                        <Button type="submit" size="sm" loading={action.busy}>
                          保存作品信息
                        </Button>
                      </form>
                    )}
                  <p className="workspace-source-text">
                    {work.sourceText || "原帖没有文字内容。"}
                  </p>
                  <h3>图片</h3>
                  <div className="workspace-image-strip">
                    {work.images.map((image, index) => (
                      <WorkImage
                        key={image.id}
                        workId={work.id}
                        image={image}
                        images={work.images}
                        index={index}
                      />
                    ))}
                  </div>
                  {productionWritable &&
                    !work.typesetHandoffStartedAt &&
                    !["published", "archived"].includes(work.workflowStatus) &&
                    user.roles.some(
                      (role) => role === "admin" || role === "source",
                    ) && (
                      <SourceHdReplacement
                        workId={work.id}
                        images={work.images}
                        revision={work.revision}
                        onChanged={async () => {
                          await query.refetch();
                        }}
                      />
                    )}
                  <WorkSourceRecord workId={work.id} />
                </Surface>
                <Surface className="workspace-panel workspace-coordination">
                  <div className="workspace-panel-heading">
                    <div>
                      <h2>任务组协调</h2>
                      <p>可提前认领后续职责；多人处理时再加入协作。</p>
                    </div>
                    {user.permissions.includes("works:admin") && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={action.busy}
                        onClick={() => void updateCollaboration(work)}
                      >
                        {work.collaborationMode === "single"
                          ? "开启多人协作"
                          : "切回单人模式"}
                      </Button>
                    )}
                  </div>
                  <div className="workspace-stage-list">
                    {user.canSkipProofreading &&
                      productionWritable &&
                      work.workflowStatus === "pending_proofread" && (
                        <SkipProofreadingButton
                          workId={id}
                          available={work.canSkipProofreading}
                          reason={work.skipProofreadingUnavailableReason}
                          disabled={action.busy}
                          onSkipped={async (updated) => {
                            queryClient.setQueryData(["work", id], updated);
                            discardEditorCache();
                            await invalidateWorkViews(id);
                          }}
                        />
                      )}
                    {coordinationStages.map((itemStage) => {
                      const latestByUser = new Map<
                        string,
                        WorkDetail["participants"][number]
                      >();
                      for (const person of work.participants) {
                        if (person.stage !== itemStage || person.leftAt)
                          continue;
                        const previous = latestByUser.get(person.userId);
                        if (
                          !previous ||
                          (!person.submittedAt && previous.submittedAt) ||
                          (Boolean(person.submittedAt) ===
                            Boolean(previous.submittedAt) &&
                            person.joinedAt > previous.joinedAt)
                        ) {
                          latestByUser.set(person.userId, person);
                        }
                      }
                      const participants = [...latestByUser.values()].sort(
                        (left, right) =>
                          left.joinedAt.localeCompare(right.joinedAt),
                      );
                      const activeParticipants = participants.filter(
                        (person) => !person.submittedAt,
                      );
                      const hasCurrentUser = participants.some(
                        (person) => person.userId === user.id,
                      );
                      const isCurrent = stage === itemStage;
                      const { canClaim, canAddProofreader } = stageClaimAccess(
                        user,
                        work,
                        itemStage,
                      );
                      const pageStage =
                        work.collaborationMode === "multi" &&
                        (itemStage === "translate" || itemStage === "typeset")
                          ? itemStage
                          : null;
                      const currentParticipant = participants.find(
                        (person) => person.userId === user.id,
                      );
                      const details = (
                        <>
                          {pageStage ? (
                            <div className="workspace-stage-people">
                              {participants.map((person) => (
                                <div
                                  key={person.id}
                                  className="workspace-stage-member"
                                >
                                  <span>
                                    <span className="workspace-participant-name">
                                      <MemberAvatar
                                        member={{
                                          id: person.userId,
                                          displayName: person.displayName,
                                          avatarVersion: person.avatarVersion,
                                        }}
                                        size="sm"
                                      />
                                      {person.displayName}
                                    </span>
                                    <small>
                                      {person.submittedAt
                                        ? "已完成"
                                        : person.participationMode === "owner"
                                          ? "负责人"
                                          : "协作者"}
                                      {!person.submittedAt &&
                                      person.contributionCurrent
                                        ? " · 已完成分工"
                                        : ""}
                                    </small>
                                    {!work.publishedCredits?.[itemStage] && (
                                      <small>
                                        署名：
                                        {person.workCreditName ??
                                          person.displayName}
                                      </small>
                                    )}
                                  </span>
                                </div>
                              ))}
                              <PublishedStageCredit
                                work={work}
                                stage={itemStage}
                              />
                            </div>
                          ) : (
                            <StageMemberSummary
                              work={work}
                              stage={itemStage}
                              emptyText={
                                itemStage === "proofread" &&
                                work.proofreadingSkipped
                                  ? "已跳过校对"
                                  : "尚未分配"
                              }
                            />
                          )}
                          {currentParticipant && (
                            <div className="workspace-stage-personal-controls">
                              {currentParticipant.userId === user.id &&
                                work.workflowStatus !== "published" &&
                                productionWritable && (
                                  <div className="workspace-credit-editor">
                                    <TextField
                                      label={`${stageLabels[itemStage]}署名`}
                                      value={
                                        temporaryCredits[
                                          currentParticipant.id
                                        ] ??
                                        currentParticipant.workCreditName ??
                                        ""
                                      }
                                      placeholder={
                                        currentParticipant.displayName
                                      }
                                      hint="留空使用成员昵称。"
                                      maxLength={100}
                                      onChange={(event) =>
                                        setTemporaryCredits((current) => ({
                                          ...current,
                                          [currentParticipant.id]:
                                            event.target.value,
                                        }))
                                      }
                                      action={
                                        <Button
                                          size="sm"
                                          variant="secondary"
                                          loading={action.busy}
                                          onClick={() =>
                                            void updateStageCredit(
                                              work,
                                              currentParticipant,
                                              itemStage,
                                            )
                                          }
                                        >
                                          保存署名
                                        </Button>
                                      }
                                    />
                                  </div>
                                )}
                              {productionWritable &&
                                !currentParticipant.submittedAt &&
                                work.collaborationMode === "multi" &&
                                currentParticipant.userId === user.id &&
                                (itemStage === "translate" ||
                                  itemStage === "typeset") && (
                                  <PageAssignmentEditor
                                    work={work}
                                    participant={currentParticipant}
                                    leaveBusy={action.busy}
                                    leaveError={
                                      currentParticipant.userId === user.id
                                        ? action.error
                                        : ""
                                    }
                                    onLeave={
                                      currentParticipant.userId === user.id
                                        ? () => leaveStage(work, itemStage)
                                        : undefined
                                    }
                                    onUpdated={(updated) =>
                                      queryClient.setQueryData(
                                        ["work", id],
                                        updated,
                                      )
                                    }
                                  />
                                )}
                            </div>
                          )}
                          <div className="workspace-stage-action">
                            {pageStage &&
                              productionWritable &&
                              user.permissions.includes("works:admin") &&
                              participants.length > 0 && (
                                <PageAssignmentEditor
                                  work={work}
                                  participant={participants[0]}
                                  manageParticipants={participants}
                                  leaveBusy={action.busy}
                                  onUpdated={(updated) =>
                                    queryClient.setQueryData(
                                      ["work", id],
                                      updated,
                                    )
                                  }
                                />
                              )}
                            {itemStage === "proofread" && canAddProofreader && (
                              <AddProofreader
                                work={work}
                                onUpdated={(updated) =>
                                  queryClient.setQueryData(
                                    ["work", id],
                                    updated,
                                  )
                                }
                              />
                            )}

                            {!pageStage && canClaim && (
                              <Button
                                size="sm"
                                loading={action.busy}
                                onClick={() => void claimStage(work, itemStage)}
                              >
                                {itemStage === "proofread" &&
                                work.collaborationMode === "multi"
                                  ? "加入校对"
                                  : "认领"}
                              </Button>
                            )}
                            {activeParticipants.length > 0 &&
                              work.collaborationMode === "single" &&
                              isCurrent &&
                              !hasCurrentUser && (
                                <span className="workspace-muted">
                                  单人模式，仅查看
                                </span>
                              )}
                            {hasCurrentUser &&
                              !pageStage &&
                              participants.some(
                                (person) =>
                                  person.userId === user.id &&
                                  !person.submittedAt,
                              ) &&
                              productionWritable && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  loading={action.busy}
                                  onClick={() =>
                                    void leaveStage(work, itemStage)
                                  }
                                >
                                  取消接取
                                </Button>
                              )}
                          </div>
                        </>
                      );
                      return (
                        <div
                          className={`workspace-stage-row${isCurrent ? " is-current" : ""}`}
                          key={itemStage}
                        >
                          <div className="workspace-stage-label">
                            <strong>{stageLabels[itemStage]}</strong>
                            {isCurrent && <small>当前阶段</small>}
                          </div>
                          {pageStage ? (
                            <PageClaimControl
                              work={work}
                              stage={pageStage}
                              canClaim={canClaim}
                              onUpdated={(updated) =>
                                queryClient.setQueryData(["work", id], updated)
                              }
                            >
                              {participants.length > 0 && (
                                <div className="page-workflow-members">
                                  <h3>参与成员</h3>
                                  {details}
                                </div>
                              )}
                            </PageClaimControl>
                          ) : (
                            details
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {user.permissions.includes("works:review:raise") &&
                    !work.openReviewCaseId &&
                    productionWritable && (
                      <form
                        className="workspace-stacked-form"
                        onSubmit={(e) => void openReview(work, e)}
                      >
                        <TextField
                          required
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          label="审核理由"
                          maxLength={2000}
                          placeholder="说明原作品需要讨论的问题"
                        />
                        <Button
                          size="sm"
                          type="submit"
                          loading={action.busy}
                          disabled={!reason.trim()}
                        >
                          内容审核
                        </Button>
                      </form>
                    )}
                  {work.openReviewCaseId && (
                    <ReviewRequestActions
                      reviewId={work.openReviewCaseId}
                      workId={work.id}
                      onUpdated={() => query.refetch()}
                    />
                  )}
                </Surface>
              </div>
              {[
                "pending_typeset",
                "typesetting",
                "pending_publish",
                "published",
                "archived",
              ].includes(work.workflowStatus) && (
                <div id="typeset-output" className="workspace-detail-output">
                  {stage === "typeset" && (
                    <section className="workspace-handoff-panel">
                      <div>
                        <h3>嵌字交接材料</h3>
                        <p>
                          原图与 LabelPlus 翻译文件位于同一个 ZIP
                          根目录，可直接交给嵌字工具使用。
                        </p>
                      </div>
                      {hasHandoffAccess ? (
                        <div className="workspace-inline-actions">
                          {!work.typesetHandoffStartedAt && (
                            <Button
                              variant="secondary"
                              loading={action.busy}
                              onClick={() =>
                                void downloadTypesetHandoffPackage(work, false)
                              }
                            >
                              仅下载检查
                            </Button>
                          )}
                          {(work.typesetHandoffStartedAt ||
                            canStartTypesetHandoff) && (
                            <Button
                              loading={action.busy}
                              onClick={() =>
                                void downloadTypesetHandoffPackage(
                                  work,
                                  canStartTypesetHandoff,
                                )
                              }
                            >
                              <Download size={16} />
                              {work.typesetHandoffStartedAt
                                ? "重新下载嵌字交接包"
                                : "开始嵌字并下载"}
                            </Button>
                          )}
                        </div>
                      ) : (
                        <p className="workspace-muted">
                          当前账号没有下载本作品交接材料的权限。
                        </p>
                      )}
                      <small>
                        {work.typesetHandoffStartedAt
                          ? `交接已于 ${dateTime(work.typesetHandoffStartedAt)} 开始，${handoffVersion(work)} 已锁定。`
                          : canStartTypesetHandoff
                            ? "仅下载检查不会锁定译文。开始嵌字后可上传本人认领页。"
                            : "检查下载不会开始嵌字。请先在任务组协调中认领嵌字页，再下载交接包并开始。"}
                      </small>
                      {handoffFeedback}
                    </section>
                  )}
                  {work.collaborationMode === "multi" ? (
                    <TypesetCollaborationPanel
                      workId={work.id}
                      actorId={user.id}
                      workRevision={work.revision}
                      canEdit={
                        productionWritable && user.roles.includes("typesetter")
                      }
                    />
                  ) : (
                    <TypesetVersionPanel
                      work={work}
                      canManage={canManageTypesetVersions}
                      canUpload={canUploadTypesetVersion}
                      canCancelSubmission={canCancelTypesetSubmission}
                      onUpdated={() => invalidateWorkViews(work.id)}
                      onWorkUpdated={async (updated) => {
                        queryClient.setQueryData(["work", work.id], updated);
                        discardEditorCache();
                        await invalidateWorkViews();
                      }}
                    />
                  )}
                </div>
              )}
              {["pending_publish", "published"].includes(work.workflowStatus) &&
                canPreparePublishing && (
                  <PublishingPanel
                    work={work}
                    canConfirm={canConfirmPublication}
                    onUpdated={() => invalidateWorkViews(work.id)}
                  />
                )}
              <Surface
                id="work-events"
                className="workspace-panel workspace-events"
              >
                <h2>事件记录</h2>
                <ol className="workspace-timeline">
                  {work.events.map((item) => (
                    <li key={item.id}>
                      <span />
                      <div>
                        <strong>{workEventTitle(item, imageNumbers)}</strong>
                        <p>{item.actorName ?? "系统"}</p>
                        <time>{dateTime(item.createdAt)}</time>
                      </div>
                    </li>
                  ))}
                </ol>
              </Surface>
            </>
          );
        }}
      </PageState>
    </PermissionGate>
  );
}
