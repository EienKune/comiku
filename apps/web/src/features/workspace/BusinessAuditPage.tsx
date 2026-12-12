import { actionLabel, eventLabels } from "./work-actions";
import { workflowLabels, reviewLabels } from "./work-status";
import { useState, type FormEvent } from "react";
import type { components } from "@comiku/api-client";
import { Search } from "lucide-react";
import { Link } from "react-router";
import {
  Badge,
  Button,
  EmptyState,
  SearchField,
  SelectField,
  Surface,
} from "../../components/ui";
import { useAccount } from "../account/account-context";
import { client, unwrap } from "../account/api";
import { SectionHeading } from "../account/forms";
import { dateTime, useApiQuery } from "./workspace-data";
import { PageState, PermissionGate, Toolbar } from "./WorkspaceShared";

type WorkEventAction = components["schemas"]["WorkEventAction"];

export function BusinessAuditPage() {
  const user = useAccount();
  const [draftSearch, setDraftSearch] = useState("");
  const [search, setSearch] = useState("");
  const [action, setAction] = useState<WorkEventAction | "all">("all");
  const [days, setDays] = useState<"7" | "30" | "90" | "all">("30");
  const [cursor, setCursor] = useState<string | null>(null);
  const [previous, setPrevious] = useState<(string | null)[]>([]);
  const query = useApiQuery(
    ["business-audit", search, action, days, cursor],
    async () =>
      unwrap(
        await client.GET("/api/audit/events", {
          params: {
            query: {
              ...(search ? { search } : {}),
              ...(action === "all" ? {} : { action }),
              ...(days === "all" ? {} : { days: Number(days) as 7 | 30 | 90 }),
              ...(cursor ? { cursor } : {}),
              limit: 30,
            },
          },
        }),
      ),
    user.permissions.includes("works:read"),
  );

  function resetPage() {
    setCursor(null);
    setPrevious([]);
  }

  function applySearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSearch(draftSearch.trim());
    resetPage();
  }

  return (
    <PermissionGate permission="works:read">
      <SectionHeading title="业务活动记录">
        查询从作品入库到发布确认的不可变事件；账号安全审计仍在账号管理页。
      </SectionHeading>
      <Toolbar>
        <form className="workspace-audit-search" onSubmit={applySearch}>
          <SearchField
            aria-label="搜索业务事件"
            placeholder="搜索作品、作者或操作人"
            value={draftSearch}
            onChange={(event) => setDraftSearch(event.target.value)}
          />
          <Button type="submit" variant="secondary">
            查询
          </Button>
        </form>
        <SelectField
          label="动作"
          value={action}
          onValueChange={(value) => {
            setAction(value as WorkEventAction | "all");
            resetPage();
          }}
        >
          <option value="all">全部动作</option>
          {(Object.entries(eventLabels) as [WorkEventAction, string][]).map(
            ([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ),
          )}
        </SelectField>
        <SelectField
          label="时间范围"
          value={days}
          onValueChange={(value) => {
            setDays(value as typeof days);
            resetPage();
          }}
        >
          <option value="7">最近 7 天</option>
          <option value="30">最近 30 天</option>
          <option value="90">最近 90 天</option>
          <option value="all">全部时间</option>
        </SelectField>
      </Toolbar>
      <PageState query={query}>
        {(page) => (
          <Surface className="workspace-audit-panel">
            <div className="workspace-panel-heading">
              <div>
                <h2>事件列表</h2>
                <p>
                  共 {page.total} 条 ·
                  {page.scope === "global"
                    ? " 全部作品范围"
                    : " 与本人相关的作品范围"}
                </p>
              </div>
            </div>
            {page.items.length ? (
              <ol className="workspace-audit-list">
                {page.items.map((item) => {
                  const workflowChanged =
                    item.fromWorkflowStatus !== item.toWorkflowStatus &&
                    item.toWorkflowStatus;
                  const reviewChanged =
                    item.fromReviewStatus !== item.toReviewStatus &&
                    item.toReviewStatus;
                  return (
                    <li key={item.id}>
                      <header>
                        <div>
                          <Badge>{actionLabel(item)}</Badge>
                          <Link to={`/works/${item.workId}`}>
                            {item.workTitle}
                          </Link>
                          <span>· {item.authorName}</span>
                        </div>
                        <time>{dateTime(item.createdAt)}</time>
                      </header>
                      <p>
                        操作人：{item.actorName ?? "系统"}
                        {workflowChanged && (
                          <> · 流程变为 {workflowLabels[workflowChanged]}</>
                        )}
                        {reviewChanged && (
                          <> · 审核变为 {reviewLabels[reviewChanged]}</>
                        )}
                      </p>
                      <details>
                        <summary>查看事件详情</summary>
                        <pre>{JSON.stringify(item.detail, null, 2)}</pre>
                      </details>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <EmptyState
                icon={<Search />}
                title="没有匹配的业务事件"
                description="调整动作、时间范围或搜索词后再试。"
              />
            )}
            <div className="workspace-audit-pagination">
              <Button
                variant="secondary"
                disabled={!previous.length}
                onClick={() => {
                  const next = [...previous];
                  setCursor(next.pop() ?? null);
                  setPrevious(next);
                }}
              >
                上一页
              </Button>
              <Button
                variant="secondary"
                disabled={!page.nextCursor}
                onClick={() => {
                  setPrevious((items) => [...items, cursor]);
                  setCursor(page.nextCursor);
                }}
              >
                下一页
              </Button>
            </div>
          </Surface>
        )}
      </PageState>
    </PermissionGate>
  );
}
