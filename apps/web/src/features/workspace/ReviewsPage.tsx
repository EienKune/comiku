import { actionLabel } from "./work-actions";
import { useConfirmation } from "../../components/use-confirmation";
import { workflowLabels } from "./work-status";
import { refreshReviewViews } from "./review-cache";
import { useState } from "react";
import type { components } from "@comiku/api-client";
import { ArrowLeft, ScanText } from "lucide-react";
import { Link, useParams } from "react-router";
import { Badge, Button, SelectField, Surface } from "../../components/ui";
import { useAccount } from "../account/account-context";
import { client, queryClient, unwrap } from "../account/api";
import { Feedback, SectionHeading } from "../account/forms";
import { useAction } from "../account/use-action";
import { ReviewRequestActions } from "./ReviewRequestActions";
import { dateTime, useApiQuery } from "./workspace-data";
import {
  PageState,
  PermissionGate,
  WorkflowBadge,
  ReviewBadge,
  Toolbar,
} from "./WorkspaceShared";
import { TypesetVersionPanel } from "./TypesetVersionPanel";
import { PublishingPanel } from "./PublishingPanel";
import { WorkImage } from "./WorkImage";

type Review = components["schemas"]["ReviewCaseDto"];

const reviewResolutionLabels: Record<
  components["schemas"]["ReviewResolution"],
  string
> = {
  continue_production: "继续制作",
  discard: "舍弃作品",
  restore_production: "恢复制作",
  approve_revision: "历史：批准内容修订",
  withdrawn: "已撤销审核请求",
  resume: "恢复原阶段（历史）",
  revise: "指定阶段返工",
  keep_pending: "继续等待",
  block: "标记阻塞",
};

export function ReviewsPage() {
  const [status, setStatus] = useState("open");
  const query = useApiQuery(["reviews", status], async () =>
    unwrap(
      await client.GET("/api/reviews", {
        params: {
          query: {
            status: (status === "discarded"
              ? "resolved"
              : status) as components["schemas"]["ReviewCaseStatus"],
            discardedOnly: status === "discarded" ? "true" : undefined,
            limit: 100,
          },
        },
      }),
    ),
  );
  return (
    <PermissionGate permission="works:read">
      <SectionHeading title="审核队列">
        统一查看挂起问题、处理历史与可恢复的舍弃作品。
      </SectionHeading>
      <Toolbar>
        <SelectField
          aria-label="审核状态"
          value={status}
          onValueChange={setStatus}
        >
          <option value="open">待处理</option>
          <option value="resolved">已处理</option>
          <option value="discarded">已舍弃 · 可恢复</option>
        </SelectField>
      </Toolbar>
      <PageState query={query} empty={(data) => !data.items.length}>
        {(data) => {
          const items = data.items;
          return (
            <div className="workspace-review-list">
              {items.map((review) => (
                <Link to={`/reviews/${review.id}`} key={review.id}>
                  <Surface>
                    <div>
                      <Badge tone="info">问题审核</Badge>
                      <h2>{review.workTitle}</h2>
                      <p>
                        {review.authorName} · {review.reason}
                      </p>
                    </div>
                    <div>
                      <ReviewBadge value={review.reviewStatus} />
                      <time>{dateTime(review.createdAt)}</time>
                    </div>
                  </Surface>
                </Link>
              ))}
            </div>
          );
        }}
      </PageState>
    </PermissionGate>
  );
}

function ReviewEvidencePanel({ review }: { review: Review }) {
  const user = useAccount();
  const query = useApiQuery(["work", review.workId], async () =>
    unwrap(
      await client.GET("/api/works/{id}", {
        params: { path: { id: review.workId } },
      }),
    ),
  );
  const showsTypesetEvidence =
    Boolean(review.openedTypesetVersionId) ||
    ["pending_typeset", "typesetting", "pending_publish", "published"].includes(
      review.openedFromWorkflowStatus,
    );
  const showsPublishingEvidence =
    user.roles.includes("operator") &&
    user.permissions.includes("reviews:resolve") &&
    ["pending_publish", "published"].includes(review.workflowStatus);

  return (
    <PageState query={query}>
      {(work) => (
        <div className="workspace-review-evidence">
          <Surface className="workspace-panel">
            <div className="workspace-panel-heading">
              <div>
                <h2>原图与译文</h2>
                <p>结合原图和服务器当前译文核对问题。</p>
              </div>
              <Link className="account-link" to={`/works/${work.id}/editor`}>
                <ScanText size={16} />
                打开译文工作区
              </Link>
            </div>
            <div className="workspace-image-grid">
              {work.images.map((image, index) => (
                <WorkImage
                  workId={work.id}
                  image={image}
                  images={work.images}
                  index={index}
                  key={image.id}
                />
              ))}
            </div>
          </Surface>
          {showsTypesetEvidence && (
            <TypesetVersionPanel
              work={work}
              canManage={false}
              canUpload={false}
              reviewSnapshotVersionId={review.openedTypesetVersionId}
              onUpdated={async () => query.refetch()}
              onWorkUpdated={async () => query.refetch()}
            />
          )}
          {showsPublishingEvidence && (
            <PublishingPanel
              work={work}
              canConfirm={false}
              onUpdated={async () => query.refetch()}
            />
          )}
          <Surface
            id="work-events"
            className="workspace-panel workspace-events"
          >
            <h2>最近作品事件</h2>
            <ol className="workspace-timeline">
              {work.events.slice(0, 12).map((item) => (
                <li key={item.id}>
                  <span />
                  <div>
                    <strong>{actionLabel(item)}</strong>
                    <p>{item.actorName ?? "系统"}</p>
                    <time>{dateTime(item.createdAt)}</time>
                  </div>
                </li>
              ))}
            </ol>
          </Surface>
        </div>
      )}
    </PageState>
  );
}

export function ReviewDetailPage() {
  const { id = "" } = useParams();
  const user = useAccount();
  const action = useAction();
  const query = useApiQuery(["review", id], async () =>
    unwrap(await client.GET("/api/reviews/{id}", { params: { path: { id } } })),
  );
  const confirmation = useConfirmation([
    id,
    query.data?.workRevision,
    query.data?.editorEpoch,
    user,
    action.busy,
  ]);
  async function resolve(
    review: Review,
    resolution: "continue_production" | "discard" | "restore_production",
  ) {
    if (
      resolution === "discard" &&
      !(await confirmation.confirm({
        title: "舍弃作品？",
        description:
          "舍弃后作品退出正常制作列表，编号、人员和成果保留，可由管理员恢复。",
        confirmLabel: "舍弃作品",
        danger: true,
      }))
    )
      return;
    await action.run(async () => {
      try {
        const updated = await unwrap(
          await client.POST("/api/reviews/{id}/resolve", {
            params: { path: { id } },
            body: {
              expectedRevision: review.workRevision,
              expectedEditorEpoch: review.editorEpoch,
              idempotencyKey: crypto.randomUUID(),
              resolution,
              confirmDiscard: resolution === "discard",
            },
          }),
        );
        queryClient.setQueryData(["review", id], updated);
        await refreshReviewViews(review.workId);
        action.setSuccess(
          resolution === "discard"
            ? "作品已舍弃，成果及历史保留"
            : "已恢复原制作进度",
        );
      } catch (error) {
        await refreshReviewViews(review.workId).catch(() => undefined);
        await query.refetch();
        throw error;
      }
    });
  }
  return (
    <PermissionGate permission="works:read">
      {confirmation.dialog}
      <div className="account-content-boundary workspace-review-detail">
        <Link className="workspace-back" to="/reviews">
          <ArrowLeft size={16} />
          返回审核队列
        </Link>
        <PageState query={query}>
          {(review) => (
            <>
              <SectionHeading title={review.workTitle}>
                {review.authorName} · 由 {review.openedByName} 发起
              </SectionHeading>
              <div className="workspace-page-badges">
                <WorkflowBadge value={review.workflowStatus} />
                <ReviewBadge value={review.reviewStatus} />
                <Badge>
                  {review.status === "open"
                    ? "待处理"
                    : review.resolution === "withdrawn"
                      ? "已撤销"
                      : "已处理"}
                </Badge>
              </div>
              {review.status === "open" && (
                <p className="workspace-notice" role="status">
                  作品制作暂停，原阶段、成员和成果保留。管理员确认继续或申请人撤销后按原进度继续。
                </p>
              )}
              <Feedback error={action.error} success={action.success} />
              <div className="workspace-detail-grid workspace-review-decision-grid">
                <Surface className="workspace-panel">
                  <h2>审核理由</h2>
                  <blockquote>{review.reason}</blockquote>
                  <dl className="workspace-description">
                    <div>
                      <dt>发起时间</dt>
                      <dd>{dateTime(review.createdAt)}</dd>
                    </div>
                    <div>
                      <dt>发起时阶段</dt>
                      <dd>{workflowLabels[review.openedFromWorkflowStatus]}</dd>
                    </div>
                    <div>
                      <dt>发起时成图</dt>
                      <dd>
                        {review.openedTypesetVersionNumber
                          ? `v${review.openedTypesetVersionNumber}`
                          : "尚无成图"}
                      </dd>
                    </div>
                    {review.resolution && (
                      <>
                        <div>
                          <dt>处理结果</dt>
                          <dd>{reviewResolutionLabels[review.resolution]}</dd>
                        </div>
                        <div>
                          <dt>处理人</dt>
                          <dd>{review.resolvedByName || "—"}</dd>
                        </div>
                        <div>
                          <dt>处理时间</dt>
                          <dd>
                            {review.resolvedAt
                              ? dateTime(review.resolvedAt)
                              : "—"}
                          </dd>
                        </div>
                        {review.resolutionNote && (
                          <div>
                            <dt>历史处理备注</dt>
                            <dd>{review.resolutionNote}</dd>
                          </div>
                        )}
                      </>
                    )}
                    {review.restoredAt && (
                      <div>
                        <dt>恢复时间</dt>
                        <dd>{dateTime(review.restoredAt)}</dd>
                      </div>
                    )}
                  </dl>
                  <div className="workspace-inline-actions">
                    <Link
                      className="account-link"
                      to={`/works/${review.workId}`}
                    >
                      查看作品上下文
                    </Link>
                    <Link
                      className="account-link"
                      to={`/works/${review.workId}/editor`}
                    >
                      查看译文工作区
                    </Link>
                  </div>
                  {review.status === "open" && (
                    <ReviewRequestActions
                      reviewId={review.id}
                      workId={review.workId}
                      showLink={false}
                      disabled={action.busy}
                      onUpdated={async () => query.refetch()}
                    />
                  )}
                </Surface>
                {user.roles.includes("admin") &&
                  (review.status === "open" || review.canRestore) && (
                    <Surface className="workspace-panel">
                      <h2>{review.canRestore ? "恢复制作" : "是否继续制作"}</h2>
                      <p>
                        {review.canRestore
                          ? "恢复原阶段及有效参与关系，作品编号、成果和历史保留。"
                          : "确认继续会解除本次挂起，完整保留原制作进度；舍弃可恢复。"}
                      </p>
                      <div className="workspace-inline-actions">
                        {review.canRestore ? (
                          <Button
                            loading={action.busy}
                            onClick={() =>
                              void resolve(review, "restore_production")
                            }
                          >
                            恢复
                          </Button>
                        ) : (
                          <>
                            <Button
                              variant="danger"
                              loading={action.busy}
                              onClick={() => void resolve(review, "discard")}
                            >
                              确认舍弃
                            </Button>
                            <Button
                              loading={action.busy}
                              onClick={() =>
                                void resolve(review, "continue_production")
                              }
                            >
                              确认继续
                            </Button>
                          </>
                        )}
                      </div>
                    </Surface>
                  )}
              </div>
              <ReviewEvidencePanel review={review} />
            </>
          )}
        </PageState>
      </div>
    </PermissionGate>
  );
}
