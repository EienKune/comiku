import { AuthorArchiveControl } from "./AuthorArchiveControl";
import { AuthorEvidenceRemovalDialog } from "./AuthorEvidenceRemovalDialog";
import { AuthorTagPicker } from "./AuthorTagPicker";
import { authorTagInput, type AuthorTagChoice } from "./author-tag-selection";
import { Avatar } from "../../components/Avatar";
import { ImagePicker } from "../../components/ImagePicker";
import { AuthorImageUpload } from "./author-image-upload";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { components } from "@comiku/api-client";
import { ArrowLeft, ArrowDown, ArrowUp } from "lucide-react";
import { Link, useParams } from "react-router";
import {
  Badge,
  Button,
  SelectField,
  Surface,
  TextField,
} from "../../components/ui";
import { AuthorAvatar } from "./AuthorAvatar";
import { sourceLanguageLabels, authorizationLabels } from "./author-labels";
import { useAccount } from "../account/account-context";
import { client, queryClient, unwrap } from "../account/api";
import { Feedback, SectionHeading } from "../account/forms";
import { useAction } from "../account/use-action";
import { AuthorAccountsPanel } from "./AuthorAccountsPanel";
import { type SourceLanguage, useApiQuery } from "./workspace-data";
import { PageState, PermissionGate } from "./WorkspaceShared";

type Author = components["schemas"]["AuthorDto"];

function AuthorSummary({ author }: { author: Author }) {
  return (
    <>
      <AuthorAvatar author={author} />
      <dl className="workspace-description">
        <div>
          <dt>授权状态</dt>
          <dd>{authorizationLabels[author.authorizationStatus]}</dd>
        </div>
        <div>
          <dt>作者母语</dt>
          <dd>{sourceLanguageLabels[author.sourceLanguage]}</dd>
        </div>
        <div>
          <dt>标签</dt>
          <dd>{author.tags.map((tag) => tag.name).join("、") || "—"}</dd>
        </div>
      </dl>
    </>
  );
}

export function AuthorDetailPage() {
  const { id = "" } = useParams();
  const user = useAccount();
  const query = useApiQuery(["author", id], async () =>
    unwrap(await client.GET("/api/authors/{id}", { params: { path: { id } } })),
  );
  const managed = useApiQuery(
    ["managed-author", id],
    async () =>
      unwrap(
        await client.GET("/api/authors/{id}/managed", {
          params: { path: { id } },
        }),
      ),
    user.permissions.includes("authors:manage"),
  );
  const evidence = useApiQuery(
    ["author-evidence", id],
    async () =>
      unwrap(
        await client.GET("/api/authors/{id}/authorization-evidence", {
          params: { path: { id } },
        }),
      ),
    user.permissions.includes("authors:sensitive"),
  );
  return (
    <PermissionGate permission="authors:read">
      <Link className="workspace-back" to="/authors">
        <ArrowLeft size={16} />
        返回作者
      </Link>
      <PageState query={{ ...query, isError: query.isError && !query.data }}>
        {(author) => (
          <>
            <SectionHeading title={author.displayName}>
              作者授权与来源账号
            </SectionHeading>
            {query.isError && (
              <p className="workspace-muted" role="status">
                作者资料更新失败，当前编辑已保留。
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void query.refetch()}
                >
                  重试作者资料
                </Button>
              </p>
            )}
            {user.permissions.includes("authors:admin") && (
              <div className="workspace-inline-actions workspace-author-actions">
                <AuthorArchiveControl author={author} />
              </div>
            )}
            <div className="workspace-detail-grid">
              <Surface className="workspace-panel">
                <h2>基本信息</h2>
                {(!user.permissions.includes("authors:manage") ||
                  !managed.data) && <AuthorSummary author={author} />}
                {user.permissions.includes("authors:manage") && (
                  <PageState
                    query={{
                      ...managed,
                      isError: managed.isError && !managed.data,
                    }}
                  >
                    {(snapshot) => (
                      <>
                        {managed.isError && (
                          <p className="workspace-muted" role="status">
                            管理资料更新失败，当前编辑已保留。
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void managed.refetch()}
                            >
                              重试读取
                            </Button>
                          </p>
                        )}
                        <AuthorEditForm
                          key={snapshot.id}
                          author={snapshot}
                          publicAuthor={author}
                        />
                      </>
                    )}
                  </PageState>
                )}
              </Surface>
              <AuthorAccountsPanel
                authorId={id}
                initialAccounts={author.externalAccounts}
              />
              {user.permissions.includes("authors:sensitive") && (
                <AuthorEvidencePanel
                  author={author}
                  items={evidence.data}
                  loading={evidence.isPending}
                  readError={evidence.isError ? evidence.error.message : ""}
                  onRetry={() => void evidence.refetch()}
                  onUpdated={async () => {
                    await Promise.all([
                      query.refetch(),
                      managed.refetch(),
                      evidence.refetch(),
                    ]);
                  }}
                />
              )}
            </div>
          </>
        )}
      </PageState>
    </PermissionGate>
  );
}

function AuthorEditForm({
  author,
  publicAuthor,
}: {
  author: components["schemas"]["ManagedAuthorDto"];
  publicAuthor: Author;
}) {
  const action = useAction();
  const [displayName, setDisplayName] = useState(author.displayName);
  const [status, setStatus] = useState(author.authorizationStatus);
  const [sourceLanguage, setSourceLanguage] = useState(author.sourceLanguage);
  const [tags, setTags] = useState<AuthorTagChoice[]>(author.tags);
  const [notes, setNotes] = useState(author.notes ?? "");
  const [avatar, setAvatar] = useState<File | null>(null);
  const saved = useRef(false);
  const [baselineRevision, setBaselineRevision] = useState(author.revision);
  const [detailsSaved, setDetailsSaved] = useState(false);
  const [metadataDirty, setMetadataDirty] = useState(false);
  const upload = useRef(new AuthorImageUpload());
  const fieldsDisabled = action.busy || detailsSaved;
  const loadSnapshot = useCallback(
    (snapshot: components["schemas"]["ManagedAuthorDto"]) => {
      setBaselineRevision(snapshot.revision);
      setDisplayName(snapshot.displayName);
      setNotes(snapshot.notes ?? "");
      setStatus(snapshot.authorizationStatus);
      setSourceLanguage(snapshot.sourceLanguage);
      setTags(snapshot.tags);
      setMetadataDirty(false);
    },
    [],
  );
  useEffect(() => {
    if (
      !metadataDirty &&
      !action.busy &&
      !detailsSaved &&
      author.revision > baselineRevision
    )
      loadSnapshot(author);
  }, [
    author,
    baselineRevision,
    metadataDirty,
    action.busy,
    detailsSaved,
    loadSnapshot,
  ]);
  async function loadLatest() {
    await action.run(async () => {
      const latest = await unwrap(
        await client.GET("/api/authors/{id}/managed", {
          params: { path: { id: author.id } },
        }),
      );
      loadSnapshot(latest);
      queryClient.setQueryData(["managed-author", author.id], latest);
      action.setSuccess("已加载最新资料，可继续编辑");
    });
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    await action.run(async () => {
      let step = "资料保存";
      try {
        if (!saved.current) {
          await unwrap(
            await client.PATCH("/api/authors/{id}", {
              params: { path: { id: author.id } },
              body: {
                displayName,
                notes: notes.trim() || null,
                sourceLanguage,
                authorizationStatus: status,
                ...authorTagInput(tags),
                expectedRevision: baselineRevision,
              },
            }),
          );
          saved.current = true;
          setDetailsSaved(true);
        }
        if (avatar) {
          step = "头像上传";
          const current = await unwrap(
            await client.GET("/api/authors/{id}/managed", {
              params: { path: { id: author.id } },
            }),
          );
          await upload.current.upload(
            {
              purpose: "author_avatar",
              resourceId: author.id,
              expectedRevision: current.revision,
            },
            [avatar],
          );
          setAvatar(null);
          queryClient.removeQueries({ queryKey: ["author-avatar", author.id] });
        }
        step = "读取保存结果";
        const refreshed = await unwrap(
          await client.GET("/api/authors/{id}/managed", {
            params: { path: { id: author.id } },
          }),
        );
        loadSnapshot(refreshed);
        await queryClient.invalidateQueries({
          queryKey: ["managed-author", author.id],
        });
        await queryClient.invalidateQueries({
          queryKey: ["author", author.id],
        });
        await queryClient.invalidateQueries({ queryKey: ["authors"] });
        saved.current = false;
        setDetailsSaved(false);
        action.setSuccess("作者信息已保存");
      } catch (error) {
        if (!saved.current) throw error;
        const message = error instanceof Error ? error.message : "请求失败";
        throw new Error(
          `作者信息已保存；${step}未完成：${message}。${/版本|更新|基线|变化|冲突/.test(message) ? "请先核对作者详情，再继续操作。" : "请继续操作，已完成步骤不会重复。"}`,
          { cause: error },
        );
      }
    });
  }
  return (
    <form
      className="workspace-stacked-form workspace-author-edit-form"
      onSubmit={(event) => void save(event)}
    >
      <ImagePicker
        label="作者头像"
        variant="avatar"
        avatarFallback={<Avatar name={displayName} size="lg" />}
        selectionStatus={detailsSaved ? "头像待确认" : "头像未保存"}
        currentAvatar={
          <AuthorAvatar author={{ ...publicAuthor, displayName }} />
        }
        avatarField={
          <TextField
            required
            label="作者昵称"
            disabled={fieldsDisabled}
            value={displayName}
            onChange={(event) => {
              setMetadataDirty(true);
              setDisplayName(event.target.value);
            }}
          />
        }
        files={avatar ? [avatar] : []}
        onChange={(files) => {
          setAvatar(files[0] ?? null);
          upload.current = new AuthorImageUpload();
        }}
        maxFileSize={5 * 1024 * 1024}
        disabled={action.busy || upload.current.locked}
      />
      <SelectField
        label="作者母语"
        disabled={fieldsDisabled}
        value={sourceLanguage}
        onValueChange={(value) => {
          setMetadataDirty(true);
          setSourceLanguage(value as SourceLanguage);
        }}
      >
        <option value="ja">日语</option>
        <option value="ko">韩语</option>
        <option value="en">英语</option>
      </SelectField>
      <SelectField
        label="授权状态"
        disabled={fieldsDisabled}
        value={status}
        onValueChange={(value) => {
          setMetadataDirty(true);
          setStatus(value as typeof status);
        }}
      >
        <option value="pending">待确认</option>
        <option value="authorized">已授权</option>
        <option value="expired">已过期</option>
        <option value="revoked">已撤销</option>
      </SelectField>
      <AuthorTagPicker
        disabled={fieldsDisabled}
        value={tags}
        onChange={(next) => {
          setMetadataDirty(true);
          setTags(next);
        }}
      />
      <label className="ui-field">
        <span className="ui-field__label">作者备注（可选）</span>
        <span className="ui-field__control">
          <textarea
            rows={3}
            maxLength={2000}
            disabled={fieldsDisabled}
            value={notes}
            onChange={(event) => {
              setMetadataDirty(true);
              setNotes(event.target.value);
            }}
          />
        </span>
      </label>
      {detailsSaved && (
        <p className="account-success" role="status">
          基础信息已保存。
          {avatar
            ? "可继续上传头像；未完成的上传会话将沿用原选择。"
            : "请继续读取保存结果。"}
        </p>
      )}
      {!detailsSaved &&
        metadataDirty &&
        (author.revision !== baselineRevision || Boolean(action.error)) && (
          <div className="workspace-stacked-form">
            <p className="workspace-muted">
              加载最新资料会替换当前未保存的基础信息。
            </p>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={action.busy}
              onClick={() => void loadLatest()}
            >
              加载最新资料
            </Button>
          </div>
        )}
      {upload.current.resultUnknown && (
        <Button
          type="button"
          variant="secondary"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              const latest = await unwrap(
                await client.GET("/api/authors/{id}/managed", {
                  params: { path: { id: author.id } },
                }),
              );
              loadSnapshot(latest);
              queryClient.setQueryData(["managed-author", author.id], latest);
              const publicSnapshot = await unwrap(
                await client.GET("/api/authors/{id}", {
                  params: { path: { id: author.id } },
                }),
              );
              queryClient.setQueryData(["author", author.id], publicSnapshot);
              queryClient.removeQueries({
                queryKey: ["author-avatar", author.id],
              });
              if (upload.current.resetUnknown()) setAvatar(null);
              action.setSuccess("已核对最新资料，请重新选择头像");
            })
          }
        >
          核对后重新选择文件
        </Button>
      )}
      <Feedback error={action.error} success={action.success} />
      <Button size="sm" type="submit" loading={action.busy}>
        {detailsSaved ? (avatar ? "继续上传头像" : "确认保存结果") : "保存作者"}
      </Button>
    </form>
  );
}

function AuthorEvidencePanel({
  author,
  items: loadedItems,
  loading,
  readError,
  onRetry,
  onUpdated,
}: {
  author: Author;
  items?: components["schemas"]["AuthorEvidenceDto"][];
  loading: boolean;
  readError: string;
  onRetry: () => void;
  onUpdated: () => Promise<unknown>;
}) {
  const action = useAction();
  const items = loadedItems ?? [];
  const unavailable = !loadedItems || Boolean(readError);
  const [removing, setRemoving] = useState<{
    id: string;
    expectedRevision: number;
  } | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const uploadProgress = useRef(new AuthorImageUpload());
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!files.length) return;
    const form = event.currentTarget;
    await action.run(async () => {
      const current = await unwrap(
        await client.GET("/api/authors/{id}", {
          params: { path: { id: author.id } },
        }),
      );
      await uploadProgress.current.upload(
        {
          purpose: "author_evidence",
          resourceId: author.id,
          expectedRevision: current.revision,
        },
        files,
      );
      setFiles([]);
      uploadProgress.current = new AuthorImageUpload();
      form.reset();
      await onUpdated();
      action.setSuccess("授权凭证已上传");
    });
  }
  async function move(index: number, offset: number) {
    const next = index + offset;
    if (next < 0 || next >= items.length) return;
    const evidenceIds = items.map((item) => item.id);
    [evidenceIds[index], evidenceIds[next]] = [
      evidenceIds[next],
      evidenceIds[index],
    ];
    await action.run(async () => {
      await unwrap(
        await client.PATCH("/api/authors/{id}/authorization-evidence/order", {
          params: { path: { id: author.id } },
          body: { evidenceIds, expectedRevision: author.revision },
        }),
      );
      await onUpdated();
    });
  }
  return (
    <Surface className="workspace-panel workspace-evidence-panel">
      <details>
        <summary>
          <span>授权凭证</span>
          {loadedItems && (
            <Badge tone={items.length ? "success" : "warning"}>
              {items.length ? `${items.length} 张` : "待补充"}
            </Badge>
          )}
        </summary>
        {readError && (
          <p className="account-error" role="alert">
            凭证读取失败：{readError}
            <Button type="button" size="sm" variant="ghost" onClick={onRetry}>
              重试读取
            </Button>
          </p>
        )}
        {loading && !loadedItems && <p role="status">正在读取凭证…</p>}
        {items.length ? (
          <div className="workspace-evidence-grid">
            {items.map((item, index) => (
              <figure key={item.id}>
                <img src={item.url} alt={`授权凭证 ${index + 1}`} />
                <figcaption>
                  <span>{Math.ceil(item.size / 1024)} KiB</span>
                  <span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={action.busy || unavailable || index === 0}
                      onClick={() => void move(index, -1)}
                    >
                      <ArrowUp size={14} />
                      上移
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={
                        action.busy || unavailable || index === items.length - 1
                      }
                      onClick={() => void move(index, 1)}
                    >
                      <ArrowDown size={14} />
                      下移
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={action.busy || unavailable}
                      onClick={() => {
                        action.clearError();
                        setRemoving({
                          id: item.id,
                          expectedRevision: author.revision,
                        });
                      }}
                    >
                      移除
                    </Button>
                  </span>
                </figcaption>
              </figure>
            ))}
          </div>
        ) : loadedItems && !readError ? (
          <p className="workspace-muted">
            有效授权尚未附凭证，不阻塞维护，但建议尽快补充。
          </p>
        ) : null}
        {removing && (
          <AuthorEvidenceRemovalDialog
            busy={action.busy}
            error={action.error}
            onCancel={() => setRemoving(null)}
            onConfirm={() =>
              void action.run(async () => {
                await unwrap(
                  await client.DELETE(
                    "/api/authors/{id}/authorization-evidence/{evidenceId}",
                    {
                      params: {
                        path: { id: author.id, evidenceId: removing.id },
                      },
                      body: { expectedRevision: removing.expectedRevision },
                    },
                  ),
                );
                setRemoving(null);
                await onUpdated();
                action.setSuccess("授权凭证已移除");
              })
            }
          />
        )}
        <form
          className="workspace-stacked-form"
          onSubmit={(event) => void upload(event)}
        >
          <ImagePicker
            label="添加凭证图片"
            multiple
            files={files}
            onChange={(next) => {
              setFiles(next);
              uploadProgress.current = new AuthorImageUpload();
            }}
            disabled={
              action.busy || unavailable || uploadProgress.current.locked
            }
          />
          {uploadProgress.current.resultUnknown && (
            <Button
              type="button"
              variant="secondary"
              disabled={action.busy || unavailable}
              onClick={() =>
                void action.run(async () => {
                  await unwrap(
                    await client.GET("/api/authors/{id}/managed", {
                      params: { path: { id: author.id } },
                    }),
                  );
                  await unwrap(
                    await client.GET(
                      "/api/authors/{id}/authorization-evidence",
                      { params: { path: { id: author.id } } },
                    ),
                  );
                  if (uploadProgress.current.resetUnknown()) setFiles([]);
                  await onUpdated();
                  action.setSuccess("已核对现有凭证，请重新选择需要补传的文件");
                })
              }
            >
              核对后重新选择文件
            </Button>
          )}
          <Feedback error={action.error} success={action.success} />
          <Button
            type="submit"
            size="sm"
            disabled={!files.length || unavailable}
            loading={action.busy}
          >
            上传凭证
          </Button>
        </form>
      </details>
    </Surface>
  );
}
