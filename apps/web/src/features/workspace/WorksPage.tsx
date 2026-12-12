import { stageLabels } from "./work-actions";
import { invalidateWorkViews } from "./work-cache";
import { useConfirmation } from "../../components/use-confirmation";
import { SourceAccountFilter } from "./SourceAccountFilter";
import {
  parseSourceSelection,
  sourceQuery,
  type SourceSelection,
} from "./source-filter-state";
import { WorkAlbum } from "./WorkAlbum";
import { WorkViewNavigation, type WorkPerspective } from "./WorkViewNavigation";
import {
  CandidateAuthorFilter,
  type CandidateAuthorChoice,
} from "./CandidateAuthorFilter";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { components } from "@comiku/api-client";
import { Images, Inbox, Grid2X2, List, Zap } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router";
import {
  Button,
  EmptyState,
  SearchField,
  SelectField,
} from "../../components/ui";
import { sourceLanguageLabels } from "./author-labels";
import { useAccount } from "../account/account-context";
import { client, unwrap } from "../account/api";
import { Feedback, SectionHeading } from "../account/forms";
import { useAction } from "../account/use-action";
import { TypesetBatchTools } from "./TypesetBatchTools";
import {
  canHandleStage,
  workViewState,
  type ClaimStage,
  type WorkTab,
} from "./work-views";
import { type Work, type SourceLanguage } from "./workspace-data";
import { PageState, PermissionGate, Toolbar } from "./WorkspaceShared";
import { PersonalWorkActions } from "./PersonalWorkActions";
import { WorkCard } from "./WorkCard";

type WorkPhase = components["schemas"]["WorkPhase"];

export function WorksPage() {
  const user = useAccount();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { view, tab, tabs } = workViewState(params, user);
  const qualificationKey = `${user.roles.join(",")}:${user.languageCapabilities.join(",")}:${user.permissions.join(",")}`;
  const isTodo = view === "work" && tab === "todo";
  const isClaim =
    view === "work" && ["translate", "proofread", "typeset"].includes(tab);
  const targetClaimStage = isClaim ? (tab as ClaimStage) : undefined;
  const [readLayout, setReadLayout] = useState<"grid" | "rows" | "album">(() =>
    params.get("layout") === "album"
      ? "album"
      : params.get("layout") === "rows"
        ? "rows"
        : "grid",
  );
  const [workLayout, setWorkLayout] = useState<"grid" | "rows">(() =>
    params.get("layout") === "rows" ? "rows" : "grid",
  );
  const layout = view === "read" ? readLayout : workLayout;
  const isAlbum = view === "read" && layout === "album";
  function setLayout(value: "grid" | "rows" | "album") {
    if (view === "read") setReadLayout(value);
    else if (value !== "album") setWorkLayout(value);
  }
  const [language, setLanguage] = useState<SourceLanguage | "all">(() => {
    const value = params.get("language");
    return value && Object.hasOwn(sourceLanguageLabels, value)
      ? (value as SourceLanguage)
      : "all";
  });
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<Record<string, Work>>({});
  const { confirm: confirmBatch, dialog: batchDialog } = useConfirmation([
    targetClaimStage,
    selected,
    qualificationKey,
  ]);
  const [search, setSearch] = useState(() => params.get("search") ?? "");
  const [mine, setMine] = useState(() => params.get("mine") === "1");
  const [authorFilter, setAuthorFilter] =
    useState<CandidateAuthorChoice | null>(() => {
      const id = params.get("authorId");
      return id &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          id,
        )
        ? { id, displayName: params.get("authorName") || "已选作者" }
        : null;
    });
  const [sourceSelection, setSourceSelection] = useState<SourceSelection>(() =>
    authorFilter ? parseSourceSelection(params.get("source")) : "all",
  );
  const deferredSearch = useDeferredValue(search.trim());
  const action = useAction();
  const runWorkAction = action.run;
  const setWorkSuccess = action.setSuccess;
  function changeView(nextView: "read" | "work", nextTab?: WorkTab) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set("view", nextView);
      next.set("tab", nextTab ?? (nextView === "work" ? "todo" : "all"));
      next.delete("phase");
      next.delete("unassignedStage");
      return next;
    });
  }
  async function changePerspective(next: WorkPerspective) {
    if (next !== "series") return changeView(next);
    const saved = new URLSearchParams(params);
    saved.set("view", view);
    saved.set("tab", tab);
    saved.set("layout", layout);
    if (search) saved.set("search", search);
    else saved.delete("search");
    if (language !== "all") saved.set("language", language);
    else saved.delete("language");
    if (mine) saved.set("mine", "1");
    else saved.delete("mine");
    if (authorFilter) {
      saved.set("authorId", authorFilter.id);
      saved.set("authorName", authorFilter.displayName);
    } else {
      saved.delete("authorId");
      saved.delete("authorName");
    }
    if (authorFilter && sourceSelection !== "all")
      saved.set("source", sourceSelection);
    else saved.delete("source");
    await navigate(`/works?${saved.toString()}`, { replace: true });
    await navigate("/works/series", {
      state: { worksViewQuery: saved.toString() },
    });
  }
  useEffect(() => {
    if (params.get("tab") && params.get("tab") !== tab) {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set("tab", tab);
          return next;
        },
        { replace: true },
      );
    }
  }, [params, setParams, tab]);
  const query = useInfiniteQuery({
    enabled: !isAlbum,
    queryKey: [
      "works",
      user.id,
      qualificationKey,
      view,
      tab,
      language,
      view === "read" && mine,
      deferredSearch,
      authorFilter?.id,
      sourceSelection,
    ],
    gcTime: 0,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) =>
      unwrap(
        await client.GET("/api/works", {
          params: {
            query: {
              ...(isTodo
                ? { view: "todo" as const }
                : isClaim
                  ? {
                      view: "recommended" as const,
                      claimStage: targetClaimStage,
                    }
                  : view === "work" && tab === "pending_publish"
                    ? { view: "publish" as const }
                    : tab !== "all"
                      ? { phase: tab as WorkPhase }
                      : {}),
              ...(language === "all" ? {} : { sourceLanguage: language }),
              ...(view === "read" && mine ? { mine: true } : {}),
              ...(deferredSearch ? { search: deferredSearch } : {}),
              ...(authorFilter
                ? { authorId: authorFilter.id, ...sourceQuery(sourceSelection) }
                : {}),
              cursor: pageParam ?? undefined,
              limit: 24,
            },
          },
        }),
      ),
    getNextPageParam: (page) => page.nextCursor,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const summary = query.data?.pages[0];
  const canQuickClaim =
    Boolean(targetClaimStage) &&
    (language === "all"
      ? (["ja", "ko", "en"] as const).some((value) =>
          canHandleStage(user, targetClaimStage!, value),
        )
      : canHandleStage(user, targetClaimStage!, language));
  useEffect(() => {
    setSelected({});
    setSelectionMode(false);
  }, [
    view,
    tab,
    language,
    mine,
    search,
    deferredSearch,
    qualificationKey,
    authorFilter,
    sourceSelection,
  ]);
  const claimSelected = useCallback(async () => {
    if (!targetClaimStage || !Object.keys(selected).length) return;
    const picks = Object.values(selected);
    const pages = picks.reduce(
      (total, work) =>
        total +
        (work.personalTasks?.find((task) => task.stage === targetClaimStage)
          ?.availablePageCount ?? work.imageCount),
      0,
    );
    const reserved = picks.filter((work) =>
      work.personalTasks?.some(
        (task) => task.stage === targetClaimStage && !task.readyToStart,
      ),
    ).length;
    const allFree =
      targetClaimStage !== "proofread" &&
      picks.some((work) => work.collaborationMode === "multi");
    if (
      !(await confirmBatch({
        title: `批量认领${stageLabels[targetClaimStage]}？`,
        description: `共 ${picks.length} 部作品，${pages} 页。${reserved ? `其中 ${reserved} 部为提前认领。` : ""}${allFree ? "多人作品将认领全部空闲页。只接部分页请取消后逐部选页。" : ""}`,
        confirmLabel: "确认接取",
      }))
    )
      return;
    await runWorkAction(async () => {
      try {
        const result = await unwrap(
          await client.POST("/api/works/stages/claims", {
            body: {
              stage: targetClaimStage,
              items: picks.map(({ id, revision }) => ({
                id,
                expectedRevision: revision,
                idempotencyKey: crypto.randomUUID(),
              })),
            },
          }),
        );
        const failures = result.results.filter(
          ({ outcome }) => outcome !== "succeeded",
        );
        setWorkSuccess(
          failures.length
            ? `${result.results.length - failures.length} 项认领成功，${failures.length} 项需重新检查`
            : `${result.results.length} 项${stageLabels[targetClaimStage]}职责已认领`,
        );
      } finally {
        setSelected({});
        setSelectionMode(false);
        await invalidateWorkViews();
      }
    });
  }, [confirmBatch, runWorkAction, selected, setWorkSuccess, targetClaimStage]);
  const selectedCount = Object.keys(selected).length;
  const topbarRegistration = useMemo(
    () =>
      selectedCount && targetClaimStage
        ? {
            content: (
              <div className="workspace-topbar-actions">
                <strong>
                  已选择 {selectedCount} 项
                  {selectedCount === 100 ? "（已达上限）" : ""}
                </strong>
                <span>批量认领{stageLabels[targetClaimStage]}</span>
                <Button
                  size="sm"
                  leadingIcon={<Zap size={15} />}
                  loading={action.busy}
                  onClick={() => void claimSelected()}
                >
                  确认认领
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelected({})}
                >
                  清除选择
                </Button>
              </div>
            ),
            collapsedLabel: `已选 ${selectedCount}`,
          }
        : null,
    [action.busy, claimSelected, selectedCount, targetClaimStage],
  );
  function tabCount(value: WorkTab) {
    if (view === "work")
      return value === "todo"
        ? (summary?.todoTotal ?? 0)
        : value === "pending_publish"
          ? (summary?.publishTotal ?? 0)
          : (summary?.claimCounts?.find((count) => count.stage === value)
              ?.count ?? 0);
    return value === "all"
      ? (summary?.phaseCounts.reduce(
          (total, entry) => total + entry.count,
          0,
        ) ?? 0)
      : (summary?.phaseCounts.find((entry) => entry.phase === value)?.count ??
          0);
  }
  function eligible(work: Work) {
    return Boolean(
      targetClaimStage &&
      work.personalTasks?.some((task) => task.stage === targetClaimStage) &&
      canHandleStage(user, targetClaimStage, work.sourceLanguage),
    );
  }
  const groups = isClaim
    ? [
        {
          key: "ready",
          title: "可立即开始",
          items: items.filter((work) =>
            work.personalTasks?.some(
              (task) => task.stage === targetClaimStage && task.readyToStart,
            ),
          ),
        },
        {
          key: "upstream",
          title: "提前认领 · 上游未完成",
          items: items.filter((work) =>
            work.personalTasks?.some(
              (task) => task.stage === targetClaimStage && !task.readyToStart,
            ),
          ),
        },
      ]
    : [{ key: "all", title: null, items }];
  function layoutToolbar(workTotal?: number, imageTotal?: number) {
    return (
      <div className="workspace-work-results-toolbar">
        <p className="workspace-result-count">
          共 {workTotal ?? "—"} 部作品
          {imageTotal !== undefined && ` · ${imageTotal} 张图片`}
          {view === "work" ? " · 各职责计数独立，不相加" : ""}
        </p>
        <div
          className="workspace-view-toggle"
          role="group"
          aria-label="作品展示方式"
        >
          <Button
            size="sm"
            variant={layout === "grid" ? "primary" : "ghost"}
            leadingIcon={<Grid2X2 size={15} />}
            aria-pressed={layout === "grid"}
            onClick={() => setLayout("grid")}
          >
            卡片
          </Button>
          <Button
            size="sm"
            variant={layout === "rows" ? "primary" : "ghost"}
            leadingIcon={<List size={15} />}
            aria-pressed={layout === "rows"}
            onClick={() => setLayout("rows")}
          >
            列表
          </Button>
          {view === "read" && (
            <Button
              size="sm"
              variant={layout === "album" ? "primary" : "ghost"}
              leadingIcon={<Images size={15} />}
              aria-pressed={layout === "album"}
              onClick={() => setLayout("album")}
            >
              相册
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <PermissionGate permission="works:read">
      <div className="account-content-boundary">
        {batchDialog}
        <TypesetBatchTools
          enabled={isTodo}
          fallbackTopbar={topbarRegistration}
        />
        <SectionHeading title="作品">
          查看流程全貌，或按自己的职务和语言能力接取工作。
        </SectionHeading>
        <WorkViewNavigation active={view} onChange={changePerspective} />
        <div
          className="workspace-tabs"
          role="tablist"
          aria-label={view === "work" ? "我的工作" : "作品阶段"}
        >
          {tabs.map((item) => (
            <button
              key={item.value}
              id={`work-tab-${view}-${item.value}`}
              type="button"
              role="tab"
              aria-controls="work-list-panel"
              tabIndex={tab === item.value ? 0 : -1}
              aria-selected={tab === item.value}
              className={tab === item.value ? "is-active" : ""}
              onClick={() => changeView(view, item.value)}
              onKeyDown={(event) => {
                if (
                  !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                    event.key,
                  )
                )
                  return;
                event.preventDefault();
                const buttons = Array.from(
                  event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>(
                    '[role="tab"]',
                  ),
                );
                const index = buttons.indexOf(event.currentTarget);
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? buttons.length - 1
                      : (index +
                          (event.key === "ArrowRight" ? 1 : -1) +
                          buttons.length) %
                        buttons.length;
                buttons[next].focus();
                buttons[next].click();
              }}
            >
              {item.label} {summary && <span>{tabCount(item.value)}</span>}
            </button>
          ))}
        </div>
        <Toolbar>
          <SearchField
            placeholder="搜索作品或作者"
            aria-label="搜索作品或作者"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <CandidateAuthorFilter
            value={authorFilter}
            onChange={(value) => {
              setAuthorFilter(value);
              setSourceSelection("all");
            }}
          />
          <SourceAccountFilter
            authorId={authorFilter?.id}
            value={sourceSelection}
            onChange={setSourceSelection}
          />
          <SelectField
            aria-label="来源语言"
            value={language}
            onValueChange={(value) =>
              setLanguage(value as SourceLanguage | "all")
            }
          >
            <option value="all">全部语言</option>
            <option value="ja">日语</option>
            <option value="ko">韩语</option>
            <option value="en">英语</option>
          </SelectField>
          {view === "read" && (
            <label className="account-checkbox dashboard-mine-filter">
              <input
                type="checkbox"
                checked={mine}
                onChange={(event) => setMine(event.target.checked)}
              />
              只看我参与的
            </label>
          )}
          {isClaim && (
            <Button
              variant={selectionMode ? "primary" : "secondary"}
              leadingIcon={<Zap size={16} />}
              disabled={!canQuickClaim}
              onClick={() => {
                setSelectionMode((value) => !value);
                setSelected({});
              }}
            >
              {selectionMode ? "结束批量选择" : "批量认领"}
            </Button>
          )}
          {selectionMode && (
            <Button
              variant="ghost"
              disabled={!items.some(eligible)}
              onClick={() =>
                setSelected(
                  Object.fromEntries(
                    items
                      .filter(eligible)
                      .slice(0, 100)
                      .map((work) => [work.id, work]),
                  ),
                )
              }
            >
              选择当前已加载
            </Button>
          )}
        </Toolbar>
        <Feedback error={action.error} success={action.success} />
        <div
          role="tabpanel"
          id="work-list-panel"
          aria-labelledby={`work-tab-${view}-${tab}`}
        >
          {isAlbum ? (
            <WorkAlbum
              key={`${tab}:${language}:${mine}:${deferredSearch}:${authorFilter?.id}:${sourceSelection}`}
              phase={tab !== "all" ? (tab as WorkPhase) : undefined}
              language={language !== "all" ? language : undefined}
              mine={mine}
              search={deferredSearch}
              authorId={authorFilter?.id}
              sourceSelection={sourceSelection}
              toolbar={layoutToolbar}
            />
          ) : (
            <>
              {layoutToolbar(summary?.total)}
              <PageState
                query={query}
                empty={(data) => (data.pages[0]?.total ?? 0) === 0}
                emptyContent={
                  <EmptyState
                    icon={<Inbox />}
                    title={
                      isTodo
                        ? "这里空空如也，去接取新的任务吧"
                        : isClaim
                          ? "暂时没有匹配的可接取任务"
                          : "这里暂时没有作品"
                    }
                    description={
                      isTodo
                        ? "提前认领的任务会在上游提交后进入待办。"
                        : isClaim
                          ? "工作视图只展示匹配本人职务和语言能力的空缺。"
                          : "调整搜索或筛选条件后再试。"
                    }
                  />
                }
              >
                {() => (
                  <>
                    {groups
                      .filter((group) => group.items.length)
                      .map((group) => (
                        <div
                          className="dashboard-recommendation-group"
                          key={group.key}
                        >
                          {group.title && <h3>{group.title}</h3>}
                          <div
                            className={`workspace-card-grid workspace-work-grid${layout === "rows" ? " workspace-work-grid--rows" : ""}`}
                          >
                            {group.items.map((work) => (
                              <WorkCard
                                key={work.id}
                                work={work}
                                actions={
                                  isTodo ? (
                                    <PersonalWorkActions
                                      work={work}
                                      view="todo"
                                    />
                                  ) : isClaim ? (
                                    <PersonalWorkActions
                                      work={work}
                                      view="recommended"
                                    />
                                  ) : undefined
                                }
                                selectionMode={selectionMode}
                                selected={work.id in selected}
                                selectionEligible={
                                  eligible(work) &&
                                  (selectedCount < 100 || work.id in selected)
                                }
                                onToggleSelected={() =>
                                  setSelected((current) => {
                                    const next = { ...current };
                                    if (work.id in next) delete next[work.id];
                                    else if (Object.keys(current).length < 100)
                                      next[work.id] = work;
                                    return next;
                                  })
                                }
                              />
                            ))}
                          </div>
                        </div>
                      ))}
                    {layout !== "album" && query.hasNextPage && (
                      <div className="workspace-pagination">
                        <Button
                          variant="secondary"
                          loading={query.isFetchingNextPage}
                          onClick={() => void query.fetchNextPage()}
                        >
                          再加载 24 部作品
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </PageState>
            </>
          )}
        </div>
      </div>
    </PermissionGate>
  );
}
