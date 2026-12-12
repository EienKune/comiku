import { actionLabel } from "./work-actions";
import { BirthdayStrip } from "../birthdays/BirthdayStrip";
import { Inbox } from "lucide-react";
import { Link } from "react-router";
import { EmptyState, Surface } from "../../components/ui";
import { useAccount } from "../account/account-context";
import { client, unwrap } from "../account/api";
import { SectionHeading } from "../account/forms";
import { TypesetBatchTools } from "./TypesetBatchTools";
import { canHandleStage, workingTabs } from "./work-views";
import { coordinationStages, dateTime, useApiQuery } from "./workspace-data";
import { PageState, PermissionGate } from "./WorkspaceShared";
import { PersonalWorkActions } from "./PersonalWorkActions";
import { WorkCard } from "./WorkCard";

export function DashboardPage() {
  const user = useAccount();
  const query = useApiQuery(
    ["dashboard"],
    async () => unwrap(await client.GET("/api/dashboard/summary")),
    user.permissions.includes("dashboard:read"),
  );
  return (
    <PermissionGate permission="dashboard:read">
      <div className="dashboard-heading">
        <SectionHeading title={`你好，${user.displayName}`} />
      </div>
      <BirthdayStrip enabled={user.permissions.includes("dashboard:read")} />
      <PageState query={query}>
        {(data) => (
          <>
            <div className="workspace-stats">
              <Surface>
                <span>全部作品</span>
                <strong>{data.totalWorks}</strong>
                <small>当前可见作品</small>
              </Surface>
              <Surface>
                <span>我的参与</span>
                <strong>{data.myParticipatingWorks}</strong>
                <small>按作品去重</small>
              </Surface>
              <Surface>
                <span>
                  {data.pendingCandidates !== null ? "待处理候选" : "待翻译"}
                </span>
                <strong>
                  {data.pendingCandidates ??
                    (data.workflowCounts.find(
                      (item) => item.status === "pending_translate",
                    )?.count ||
                      0)}
                </strong>
                <small>
                  {data.pendingCandidates !== null
                    ? "等待筛选入库"
                    : "等待加入翻译"}
                </small>
              </Surface>
              <Surface>
                <span>审核异常</span>
                <strong>
                  {data.reviewCounts
                    .filter((item) => item.status !== "normal")
                    .reduce((sum, item) => sum + item.count, 0)}
                </strong>
                <small>待审核与阻塞</small>
              </Surface>
            </div>
            {user.permissions.includes("works:read") && (
              <>
                <TypesetBatchTools />
                <PersonalWorkSection view="todo" />
                <PersonalWorkSection view="recommended" />
              </>
            )}
            <Surface className="workspace-activity-panel">
              <div className="workspace-panel-heading">
                <div>
                  <h2>最近活动</h2>
                </div>
                <Link to="/audit">查看全部</Link>
              </div>
              {data.recentActivity.length ? (
                <ol className="workspace-activity-list">
                  {data.recentActivity.map((item) => (
                    <li key={item.id}>
                      <div>
                        <strong>{actionLabel(item)}</strong>
                        <Link to={`/works/${item.workId}`}>
                          {item.workTitle}
                        </Link>
                      </div>
                      <span>
                        {item.actorName ?? "系统"} · {dateTime(item.createdAt)}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="workspace-muted">当前范围内还没有业务事件。</p>
              )}
            </Surface>
          </>
        )}
      </PageState>
    </PermissionGate>
  );
}

function PersonalWorkSection({ view }: { view: "todo" | "recommended" }) {
  const user = useAccount();
  // Keep the existing invalidation prefix shared by every workflow mutation.
  const query = useApiQuery(
    ["dashboard-works", user.id, user.revision, view],
    async () =>
      unwrap(
        await client.GET("/api/works/overview", {
          params: { query: { view } },
        }),
      ),
  );
  const isTodo = view === "todo";
  const hasWorkQualification = coordinationStages.some((stage) =>
    (["ja", "ko", "en"] as const).some((language) =>
      canHandleStage(user, stage, language),
    ),
  );
  const title = isTodo ? "我的待办" : "推荐接取";
  const tasks =
    query.data?.items.flatMap((work) => work.personalTasks ?? []) ?? [];
  const recommendedTab =
    tasks.find((task) => task.readyToStart)?.stage ??
    tasks[0]?.stage ??
    workingTabs(user).find((tab) =>
      ["translate", "proofread", "typeset"].includes(tab.value),
    )?.value ??
    "todo";
  const recommendedLink = `/works?view=work&tab=${recommendedTab}`;
  return (
    <section className="dashboard-works" aria-label={title}>
      <div className="dashboard-works-heading">
        <h2>
          {title} <small>{query.data?.total ?? 0}</small>
        </h2>
        <Link to={isTodo ? "/works?view=work&tab=todo" : recommendedLink}>
          {isTodo ? "查看全部待办" : "查看全部推荐"}
        </Link>
      </div>
      <PageState query={query}>
        {(page) =>
          page.items.length ? (
            <>
              {isTodo ? (
                <div className="workspace-card-grid workspace-work-grid">
                  {page.items.map((work) => (
                    <WorkCard
                      compact
                      key={work.id}
                      work={work}
                      actions={<PersonalWorkActions work={work} view={view} />}
                    />
                  ))}
                </div>
              ) : (
                [true, false].map((ready) => {
                  const works = page.items.filter(
                    (work) =>
                      work.personalTasks?.some((task) => task.readyToStart) ===
                      ready,
                  );
                  return works.length ? (
                    <div
                      key={String(ready)}
                      className="dashboard-recommendation-group"
                    >
                      <h3>{ready ? "可立即开始" : "提前认领 · 上游未完成"}</h3>
                      <div className="workspace-card-grid workspace-work-grid">
                        {works.map((work) => (
                          <WorkCard
                            compact
                            key={work.id}
                            work={work}
                            actions={
                              <PersonalWorkActions work={work} view={view} />
                            }
                          />
                        ))}
                      </div>
                    </div>
                  ) : null;
                })
              )}
            </>
          ) : (
            <>
              <EmptyState
                icon={<Inbox />}
                title={
                  hasWorkQualification
                    ? isTodo
                      ? "这里空空如也，去接取新的任务吧"
                      : "暂时没有匹配的可接取任务"
                    : "暂无可处理的翻校嵌任务"
                }
                description={
                  hasWorkQualification
                    ? isTodo
                      ? "提前认领的任务会在上游提交后进入待办。"
                      : "推荐会按你的职务和语言能力更新。"
                    : "图源、运营和审核请使用各自的功能入口。"
                }
              />
              {isTodo && hasWorkQualification && (
                <Link to={recommendedLink}>去接取新任务</Link>
              )}
            </>
          )
        }
      </PageState>
    </section>
  );
}
