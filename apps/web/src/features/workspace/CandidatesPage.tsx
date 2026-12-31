import { invalidateWorkViews } from "./work-cache";
import { sourceAccountLabel } from "./source-account-label";
import { SourceAccountFilter } from "./SourceAccountFilter";
import { sourceQuery, type SourceSelection } from "./source-filter-state";
import {
  CandidateAuthorFilter,
  type CandidateAuthorChoice,
} from "./CandidateAuthorFilter";
import { CandidateDraftLeaveGuard } from "./CandidateDraftLeaveGuard";
import {
  candidateImageDraftChanged,
  candidateImageSelectionSummary,
  type CandidateImageDraft,
} from "./candidate-image-drafts";
import { CandidateImageEditor } from "./CandidateImageEditor";
import { CandidateImportConfirmation } from "./CandidateImportConfirmation";
import { useCandidateImageImport } from "./use-candidate-image-import";
import { CandidateCompositionEditor } from "./CandidateCompositionEditor";
import { CandidateCompositionConfirmation } from "./CandidateCompositionConfirmation";
import { CandidateCompositionAction } from "./CandidateCompositionAction";
import { useCandidateComposition } from "./use-candidate-composition";
import { compositionEligibility } from "./candidate-composition-model";
import type { CandidateImportEntry } from "./candidate-import-state";
import { CandidateInspectionScope } from "./CandidateInspectionScope";
import { CandidateCard } from "./CandidateCard";
import { CandidateDiscardDialog } from "./CandidateDiscardDialog";
import { CandidateRulesDialog } from "./CandidateRulesDialog";
import {
  useCandidateReviewSession,
  type CandidateBaseFilter,
} from "./use-candidate-review-session";
import {
  CANDIDATE_SELECTION_LIMIT,
  canCancelLoadedCandidates,
} from "./candidate-selection";
import { useCandidateAnalysisRefresh } from "./use-candidate-analysis-refresh";
import { SourceSyncControl } from "./SourceSyncControl";
import { Avatar } from "../../components/Avatar";
import { FeedbackToast, type ToastNotice } from "../../components/ErrorToast";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@comiku/api-client";
import { RefreshCw, Inbox, Upload } from "lucide-react";
import { Link } from "react-router";
import { Badge, Button, EmptyState, SelectField } from "../../components/ui";
import { isDisplayableImageUrl } from "../../components/media-url";
import { sourceLanguageLabels } from "./author-labels";
import { useAccount } from "../account/account-context";
import { useTopbarActions } from "../account/topbar-actions";
import { client, queryClient, unwrap } from "../account/api";
import { Feedback, SectionHeading } from "../account/forms";
import { useAction } from "../account/use-action";
import {
  type Candidate,
  type SourceLanguage,
  useApiQuery,
} from "./workspace-data";
import { PageState, PermissionGate, Toolbar } from "./WorkspaceShared";
import { ManualCandidateUpload } from "./ManualCandidateUpload";
import "./candidates.css";
import "./candidate-toolbar.css";

const candidateLabels: Record<string, string> = {
  pending: "待处理",
  imported: "已入库",
  discarded: "已忽略",
};

type CandidateTriageGroup = Candidate["triageGroup"];

const candidateTriageSections: {
  value: CandidateTriageGroup;
  title: string;
}[] = [
  { value: "priority", title: "优先审核" },
  { value: "uncertain", title: "待判断" },
  { value: "low_priority", title: "低优先级" },
];

function CandidateDescription({ text }: { text: string | null }) {
  const container = useRef<HTMLDivElement>(null);
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [expandable, setExpandable] = useState(false);
  useLayoutEffect(() => {
    const element = paragraph.current;
    const wrapper = container.current;
    if (!element || !wrapper) return;
    const measure = () => {
      // Measure the actual three-line layout even while the text is expanded.
      // Restore the visible class synchronously so inspection never flickers.
      const collapsed = element.classList.contains(
        "candidate-description__collapsed",
      );
      element.classList.add("candidate-description__collapsed");
      const overflows = element.scrollHeight > element.clientHeight;
      if (!collapsed)
        element.classList.remove("candidate-description__collapsed");
      setExpandable(overflows);
      if (!overflows) setExpanded(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [text]);
  return (
    <div ref={container} className="candidate-description">
      {text && (
        <p
          ref={paragraph}
          className={expanded ? undefined : "candidate-description__collapsed"}
        >
          {text}
        </p>
      )}
      <span className="candidate-description-controls">
        {expandable && (
          <button
            type="button"
            className="candidate-description__toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "收起全文" : "展开全文"}
          </button>
        )}
      </span>
    </div>
  );
}

function CandidateAuthorIdentity({ candidate }: { candidate: Candidate }) {
  const avatar = useApiQuery(
    ["candidate-author-avatar", candidate.authorId],
    async () =>
      unwrap(
        await client.GET("/api/authors/{id}/avatar/url", {
          params: { path: { id: candidate.authorId } },
        }),
      ),
    candidate.authorAvatarAvailable,
  );
  return (
    <div className="workspace-candidate-author">
      <Avatar
        className="workspace-author-avatar"
        name={candidate.authorName}
        src={
          avatar.data?.url && isDisplayableImageUrl(avatar.data.url)
            ? avatar.data.url
            : undefined
        }
        loading="lazy"
      />
      <div>
        <h2 title={candidate.authorName}>{candidate.authorName}</h2>
        <span
          title={sourceAccountLabel(
            candidate.platform,
            candidate.sourceAccount,
          )}
        >
          {sourceAccountLabel(candidate.platform, candidate.sourceAccount)}
        </span>
        <div className="candidate-author-meta">
          <span>
            {candidate.platform === "x"
              ? "X"
              : candidate.platform === "pixiv"
                ? "Pixiv"
                : candidate.platform}
          </span>
          <span>{sourceLanguageLabels[candidate.sourceLanguage]}</span>
          <time dateTime={candidate.postedAt}>
            {new Date(candidate.postedAt).toLocaleDateString("zh-CN")}
          </time>
        </div>
      </div>
    </div>
  );
}

function CandidateGridSection({
  status,
  group,
  baseFilter,
  sessionId,
  onExpired,
  selected,
  onToggle,
  onSelectLoaded,
  onRetryAnalysis,
  open = true,
  onOpenChange,
  scopeTotal,
  imageDrafts,
  onEditImages,
  busy,
}: {
  status: components["schemas"]["CandidateStatus"];
  group?: CandidateTriageGroup;
  baseFilter: CandidateBaseFilter;
  sessionId?: string;
  onExpired: (id: string) => Promise<void>;
  selected: ReadonlyMap<string, number>;
  onToggle: (candidate: Candidate) => void;
  onSelectLoaded: (candidates: Candidate[]) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  scopeTotal?: number;
  onRetryAnalysis: (candidate: Candidate) => void;
  imageDrafts: Record<string, CandidateImageDraft>;
  onEditImages: (candidate: Candidate) => void;
  busy: boolean;
}) {
  const user = useAccount();
  const cache = useQueryClient();
  const query = useInfiniteQuery({
    queryKey: [
      "candidates",
      status,
      group ?? "timeline",
      sessionId,
      baseFilter,
    ],
    enabled: Boolean(sessionId) && open,
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const response = await client.GET("/api/candidates", {
        signal,
        params: {
          query: {
            ...baseFilter,
            status,
            reviewSessionId: sessionId,
            ...(group ? { triageGroup: group } : {}),
            cursor: pageParam ?? undefined,
            limit: 24,
          },
        },
      });
      if (
        (response.response.status === 410 ||
          response.response.status === 409) &&
        sessionId
      )
        await onExpired(sessionId);
      return unwrap(response);
    },
    getNextPageParam: (page) => page.nextCursor,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const liveTotal = query.data?.pages[0]?.total;
  const total = liveTotal ?? scopeTotal ?? 0;
  useEffect(() => {
    if (!group || liveTotal === undefined) return;
    cache.setQueryData<components["schemas"]["CandidateReviewSessionDto"]>(
      ["candidate-review-session", baseFilter],
      (current) =>
        current &&
        current.sessionId === sessionId &&
        current.counts[group] !== liveTotal
          ? { ...current, counts: { ...current.counts, [group]: liveTotal } }
          : current,
    );
  }, [cache, group, liveTotal, baseFilter, sessionId]);
  const section = candidateTriageSections.find((item) => item.value === group);
  const loadedSelection = group &&
    user.permissions.includes("candidates:manage") && (
      <div className="workspace-candidate-section-actions">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy || !items.length}
          title={`每批最多选择 ${CANDIDATE_SELECTION_LIMIT} 个帖子`}
          onClick={() => onSelectLoaded(items)}
        >
          {canCancelLoadedCandidates(selected, items)
            ? "取消当前已加载选择"
            : "选择当前已加载内容"}
        </Button>
      </div>
    );
  const content = (
    <>
      {items.length ? (
        <div className="workspace-card-grid workspace-media-grid">
          {items.map((candidate) => (
            <CandidateCard
              key={candidate.id}
              candidate={candidate}
              statusLabel={candidateLabels[candidate.status]}
              author={<CandidateAuthorIdentity candidate={candidate} />}
              description={<CandidateDescription text={candidate.text} />}
              canManage={user.permissions.includes("candidates:manage")}
              selected={selected.has(candidate.id)}
              selectionDisabled={
                busy ||
                (!selected.has(candidate.id) &&
                  selected.size >= CANDIDATE_SELECTION_LIMIT)
              }
              onToggle={() => onToggle(candidate)}
              onRetryAnalysis={() => onRetryAnalysis(candidate)}
              onToggleOrdering={() => onEditImages(candidate)}
              editingDisabled={busy}
              imageSelection={
                imageDrafts[candidate.id] &&
                candidateImageDraftChanged(imageDrafts[candidate.id])
                  ? candidateImageSelectionSummary(imageDrafts[candidate.id])
                  : undefined
              }
            >
              {candidate.status === "imported" && (
                <div className="candidate-imported-works">
                  {candidate.works?.length ? (
                    candidate.works.map((work) => (
                      <Link key={work.id} to={`/works/${work.id}`}>
                        {work.title?.trim() || `作品 #${work.workNumber}`}
                      </Link>
                    ))
                  ) : candidate.workId ? (
                    <Link to={`/works/${candidate.workId}`}>查看作品</Link>
                  ) : null}
                </div>
              )}
            </CandidateCard>
          ))}
        </div>
      ) : !query.isPending ? (
        <EmptyState
          icon={<Inbox />}
          title="这个区域暂时没有候选"
          description="调整检索条件或抓取新内容后再查看。"
        />
      ) : null}
      {query.hasNextPage && (
        <Button
          variant="secondary"
          loading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          再加载 24 个
        </Button>
      )}
    </>
  );
  if (!section) return <PageState query={query}>{() => content}</PageState>;
  return (
    <details
      id={`candidate-section-${group}`}
      className="workspace-candidate-section"
      open={open}
      onToggle={(event) => onOpenChange?.(event.currentTarget.open)}
    >
      <summary>
        <span>
          <strong>{section.title}</strong>
        </span>
        <Badge>{total}</Badge>
      </summary>
      {open && loadedSelection}
      {open && <PageState query={query}>{() => content}</PageState>}
    </details>
  );
}

export function CandidatesPage() {
  const user = useAccount();
  const action = useAction();
  useCandidateAnalysisRefresh();
  const [status, setStatus] = useState("pending");
  const [language, setLanguage] = useState<SourceLanguage | "all">("all");
  const [fetchedRange, setFetchedRange] = useState("all");
  const [authorFilter, setAuthorFilter] =
    useState<CandidateAuthorChoice | null>(null);
  const [sourceSelection, setSourceSelection] =
    useState<SourceSelection>("all");
  const refreshCandidates = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["candidates"] }),
        invalidateWorkViews(),
      ]),
    [],
  );
  const compositionSettler = useRef<
    (sources: readonly CandidateImportEntry[]) => void
  >(() => {});
  const [importToast, setImportToast] = useState<ToastNotice | null>(null);
  const dismissImportToast = useCallback(() => setImportToast(null), []);
  const composition = useCandidateComposition(
    useCallback(
      (sources: readonly CandidateImportEntry[]) =>
        compositionSettler.current(sources),
      [],
    ),
    refreshCandidates,
    setImportToast,
  );
  const imageImport = useCandidateImageImport(
    refreshCandidates,
    setImportToast,
    composition.locked,
  );
  compositionSettler.current = imageImport.settleComposition;
  const {
    selected,
    toggle,
    toggleLoaded,
    clearSelection,
    openEditor,
    openConfirmation,
    settleOther,
  } = imageImport;
  const candidateBusy = action.busy || imageImport.locked;
  const [showUpload, setShowUpload] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [discardIntent, setDiscardIntent] = useState<Map<
    string,
    number
  > | null>(null);
  const lowStorageKey = `comiku.candidates.low-priority-open:${user.id}`;
  const [lowOpen, setLowOpen] = useState(() => {
    try {
      return window.localStorage.getItem(lowStorageKey) === "true";
    } catch {
      return false;
    }
  });
  function changeLowOpen(open: boolean) {
    setLowOpen(open);
    try {
      window.localStorage.setItem(lowStorageKey, String(open));
    } catch {
      /* Temporary expansion works without storage. */
    }
  }
  const [expandedGroups, setExpandedGroups] = useState({
    priority: true,
    uncertain: true,
  });
  function changeGroupOpen(group: CandidateTriageGroup, open: boolean) {
    if (group === "low_priority") changeLowOpen(open);
    else setExpandedGroups((current) => ({ ...current, [group]: open }));
  }
  function locateGroup(group: CandidateTriageGroup) {
    changeGroupOpen(group, true);
    requestAnimationFrame(() =>
      document.getElementById(`candidate-section-${group}`)?.scrollIntoView?.({
        block: "start",
        behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")
          .matches
          ? "instant"
          : "smooth",
      }),
    );
  }
  const baseFilter = useMemo<CandidateBaseFilter>(
    () => ({
      status: status as components["schemas"]["CandidateStatus"],
      ...(language === "all" ? {} : { sourceLanguage: language }),
      ...(authorFilter
        ? { authorId: authorFilter.id, ...sourceQuery(sourceSelection) }
        : {}),
      ...(fetchedRange === "all"
        ? {}
        : {
            fetchedAfter: new Date(
              Date.now() - Number(fetchedRange) * 86400000,
            ).toISOString(),
          }),
    }),
    [status, language, authorFilter, fetchedRange, sourceSelection],
  );
  const review = useCandidateReviewSession(baseFilter);
  const runCandidateAction = action.run;
  const setCandidateSuccess = action.setSuccess;
  async function retryAnalysis(candidate: Candidate) {
    if (imageImport.locked) return;
    await action.run(async () => {
      await unwrap(
        await client.POST("/api/candidates/{id}/analysis-retry", {
          params: { path: { id: candidate.id } },
        }),
      );
      await queryClient.invalidateQueries({ queryKey: ["candidates"] });
      action.setSuccess("识别已重新排队");
    });
  }
  const batch = useCallback(
    async (kind: "discard" | "restore", submitted = selected) => {
      if (imageImport.locked) return;
      const items = [...submitted].map(([id, expectedRevision]) => ({
        id,
        expectedRevision,
      }));
      if (!items.length) return;
      await runCandidateAction(async () => {
        const result = await unwrap(
          await client.POST("/api/candidates/actions", {
            body: { action: kind, items },
          }),
        );
        const failures = result.results.filter(
          (item) => !["succeeded", "unchanged"].includes(item.outcome),
        );
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["candidates"] }),
          invalidateWorkViews(),
        ]);
        settleOther(result.results, submitted);
        setCandidateSuccess(
          failures.length
            ? `${result.results.length - failures.length} 项成功，${failures.length} 项需重新检查`
            : `${result.results.length} 项处理完成`,
        );
      });
    },
    [
      runCandidateAction,
      selected,
      setCandidateSuccess,
      settleOther,
      imageImport.locked,
    ],
  );
  const selectedCount = selected.size;
  const compositionLockedReason = candidateBusy ? "请先确认本次操作结果" : "";
  const mergeReason =
    compositionLockedReason ||
    compositionEligibility(imageImport.state, "merge");
  const splitReason =
    compositionLockedReason ||
    compositionEligibility(imageImport.state, "split");
  const openComposition = composition.open;
  const openMerge = useCallback(
    () => openComposition("merge", imageImport.state),
    [openComposition, imageImport.state],
  );
  const openSplit = useCallback(
    () => openComposition("split", imageImport.state),
    [openComposition, imageImport.state],
  );
  const topbarRegistration = useMemo(
    () =>
      selectedCount
        ? {
            content: (
              <div className="workspace-topbar-actions candidate-batch-actions">
                <div className="candidate-batch-selection">
                  <strong>已选择 {selectedCount} 项候选</strong>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={candidateBusy}
                    onClick={clearSelection}
                  >
                    取消选择
                  </Button>
                </div>
                <div className="candidate-batch-operations">
                  {status === "pending" ||
                  imageImport.uncertain ||
                  composition.uncertain ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={candidateBusy}
                        onClick={() => setDiscardIntent(new Map(selected))}
                      >
                        忽略所选（{selectedCount}）
                      </Button>
                      <CandidateCompositionAction
                        reason={mergeReason}
                        label="合并入库"
                        onClick={openMerge}
                      />
                      <CandidateCompositionAction
                        reason={splitReason}
                        label="拆分入库"
                        onClick={openSplit}
                      />
                      {composition.uncertain && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={composition.reopen}
                        >
                          查看本次拆合入库
                        </Button>
                      )}
                      <Button
                        size="sm"
                        loading={imageImport.busy}
                        disabled={action.busy || composition.locked}
                        onClick={openConfirmation}
                      >
                        {imageImport.uncertain
                          ? "查看本次入库"
                          : `入库所选（${selectedCount}）`}
                      </Button>
                    </>
                  ) : status === "discarded" ? (
                    <Button
                      size="sm"
                      loading={action.busy}
                      disabled={imageImport.locked}
                      onClick={() => void batch("restore")}
                    >
                      恢复所选（{selectedCount}）
                    </Button>
                  ) : null}
                </div>
              </div>
            ),
            collapsedLabel: `已选 ${selectedCount}`,
          }
        : null,
    [
      action.busy,
      batch,
      selectedCount,
      status,
      selected,
      candidateBusy,
      imageImport.busy,
      imageImport.locked,
      imageImport.uncertain,
      clearSelection,
      openConfirmation,
      mergeReason,
      splitReason,
      openMerge,
      openSplit,
      composition.uncertain,
      composition.locked,
      composition.reopen,
    ],
  );
  useTopbarActions(topbarRegistration);
  return (
    <PermissionGate permission="candidates:read">
      <CandidateInspectionScope>
        <CandidateDraftLeaveGuard
          dirty={imageImport.dirty || composition.dirty}
        />
        <div className="candidate-page-controls">
          <div className="candidate-page-heading">
            <SectionHeading title="候选池">
              筛选已抓取的图片组，批量入库为作品。
            </SectionHeading>
          </div>
          <Toolbar className="candidate-toolbar">
            <CandidateAuthorFilter
              value={authorFilter}
              onChange={(value) => {
                setAuthorFilter(value);
                setSourceSelection("all");
                clearSelection();
              }}
            />
            <SourceAccountFilter
              authorId={authorFilter?.id}
              value={sourceSelection}
              disabled={imageImport.locked || composition.locked}
              onChange={(value) => {
                setSourceSelection(value);
                clearSelection();
              }}
            />
            <SelectField
              aria-label="候选状态"
              value={status}
              onValueChange={(value) => {
                setStatus(value);
                clearSelection();
              }}
            >
              <option value="pending">待处理</option>
              <option value="imported">已入库</option>
              <option value="discarded">已忽略</option>
            </SelectField>
            <SelectField
              aria-label="来源语言"
              value={language}
              onValueChange={(value) => {
                setLanguage(value as SourceLanguage | "all");
                clearSelection();
              }}
            >
              <option value="all">全部语言</option>
              <option value="ja">日语</option>
              <option value="ko">韩语</option>
              <option value="en">英语</option>
            </SelectField>
            <SelectField
              aria-label="抓取时间"
              value={fetchedRange}
              onValueChange={(value) => {
                setFetchedRange(value);
                clearSelection();
              }}
            >
              <option value="all">全部时间</option>
              <option value="1">最近 24 小时</option>
              <option value="7">最近 7 天</option>
              <option value="30">最近 30 天</option>
            </SelectField>
          </Toolbar>
          <div className="candidate-list-controls">
            <nav
              className="candidate-section-nav"
              aria-label="候选审核区域"
              aria-hidden={status !== "pending"}
              inert={status !== "pending"}
            >
              {candidateTriageSections.map((section) => (
                <button
                  key={section.value}
                  type="button"
                  onClick={() => locateGroup(section.value)}
                >
                  {section.title}{" "}
                  <span>{review.session?.counts[section.value] ?? 0}</span>
                </button>
              ))}
            </nav>
            <div
              className="candidate-toolbar-actions"
              role="group"
              aria-label="候选操作"
            >
              <Button
                variant="secondary"
                leadingIcon={<RefreshCw size={16} />}
                title="纳入新候选与最新排序，保留当前选择"
                loading={review.refreshing}
                disabled={review.isPending}
                onClick={() => void review.refresh()}
              >
                刷新列表
              </Button>
              {user.permissions.includes("candidates:manage") && (
                <>
                  <Button
                    variant="secondary"
                    leadingIcon={<Upload size={16} />}
                    onClick={() => setShowUpload((value) => !value)}
                  >
                    手动上传
                  </Button>
                  <SourceSyncControl onCompleted={invalidateWorkViews} />
                </>
              )}
              <Button variant="secondary" onClick={() => setShowRules(true)}>
                审核规则
              </Button>
            </div>
          </div>
        </div>
        {showRules && (
          <CandidateRulesDialog
            canManage={user.permissions.includes("authors:admin")}
            onClose={() => setShowRules(false)}
          />
        )}

        {showUpload && (
          <ManualCandidateUpload
            onClose={() => setShowUpload(false)}
            onImportNotice={setImportToast}
            onUploaded={() =>
              Promise.all([
                queryClient.invalidateQueries({ queryKey: ["candidates"] }),
                invalidateWorkViews(),
              ])
            }
          />
        )}
        <Feedback
          error={imageImport.error || review.error || action.error}
          success={imageImport.success || action.success}
        />
        {composition.visible &&
          composition.draft &&
          (composition.phase === "editing" ? (
            <CandidateCompositionEditor
              draft={composition.draft}
              onChange={composition.update}
              onReview={composition.review}
              onClose={composition.close}
            />
          ) : (
            <CandidateCompositionConfirmation
              draft={composition.draft}
              phase={composition.phase!}
              result={composition.result}
              error={composition.error}
              onConfirm={() => void composition.submit()}
              onLookup={() => void composition.lookup()}
              onEdit={composition.edit}
              onClose={composition.close}
            />
          ))}
        {imageImport.confirmation && (
          <CandidateImportConfirmation
            {...imageImport.confirmation}
            onSeriesIntentChange={imageImport.setSeriesIntent}
            onEdit={(entry) => openEditor(entry.candidate)}
            onConfirm={() => void imageImport.submit()}
            onClose={imageImport.closeConfirmation}
          />
        )}
        {imageImport.editor && (
          <CandidateImageEditor
            key={`${imageImport.editor.id}:${imageImport.editor.revision}:${imageImport.editorVersion}`}
            candidate={imageImport.editor}
            draft={imageImport.state.drafts[imageImport.editor.id]}
            selectionRevision={selected.get(imageImport.editor.id)}
            onApply={imageImport.applyEditor}
            onClose={imageImport.closeEditor}
            onResetSource={() => void imageImport.resetEditor()}
            reloading={imageImport.reloading}
            error={imageImport.error}
          />
        )}
        <FeedbackToast notice={importToast} onDismiss={dismissImportToast} />
        {discardIntent && (
          <CandidateDiscardDialog
            count={discardIntent.size}
            onCancel={() => setDiscardIntent(null)}
            onConfirm={() => {
              const submitted = discardIntent;
              setDiscardIntent(null);
              void batch("discard", submitted);
            }}
          />
        )}
        {status === "pending" ? (
          <div className="workspace-candidate-sections">
            {candidateTriageSections.map((section) => (
              <CandidateGridSection
                key={section.value}
                status="pending"
                group={section.value}
                baseFilter={baseFilter}
                sessionId={review.session?.sessionId}
                onExpired={review.refresh}
                selected={selected}
                onToggle={toggle}
                onSelectLoaded={toggleLoaded}
                open={
                  section.value === "low_priority"
                    ? lowOpen
                    : expandedGroups[section.value]
                }
                onOpenChange={(open) => changeGroupOpen(section.value, open)}
                scopeTotal={review.session?.counts[section.value]}
                onRetryAnalysis={(candidate) => void retryAnalysis(candidate)}
                imageDrafts={imageImport.state.drafts}
                busy={candidateBusy}
                onEditImages={openEditor}
              />
            ))}
          </div>
        ) : (
          <CandidateGridSection
            status={status as components["schemas"]["CandidateStatus"]}
            baseFilter={baseFilter}
            sessionId={review.session?.sessionId}
            onExpired={review.refresh}
            selected={selected}
            onToggle={toggle}
            onSelectLoaded={toggleLoaded}
            onRetryAnalysis={(candidate) => void retryAnalysis(candidate)}
            imageDrafts={imageImport.state.drafts}
            busy={candidateBusy}
            onEditImages={openEditor}
          />
        )}
      </CandidateInspectionScope>
    </PermissionGate>
  );
}
