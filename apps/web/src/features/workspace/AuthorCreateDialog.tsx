import { AuthorTagPicker } from "./AuthorTagPicker";
import { authorTagInput, type AuthorTagChoice } from "./author-tag-selection";
import { Avatar } from "../../components/Avatar";
import { ImagePicker } from "../../components/ImagePicker";
import { ErrorToast } from "../../components/ErrorToast";
import { AuthorImageUpload } from "./author-image-upload";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useQuery } from "@tanstack/react-query";
import type { components } from "@comiku/api-client";
import { Download, Upload, X } from "lucide-react";
import { Link } from "react-router";
import { Button, SelectField, TextField } from "../../components/ui";
import { useAccount } from "../account/account-context";
import {
  authenticatedFetch,
  client,
  queryClient,
  unwrap,
} from "../account/api";
import { Feedback } from "../account/forms";
import { useAction } from "../account/use-action";
import { AuthorCollectionFields } from "./AuthorCollectionFields";
import {
  canPreserveProfileAvatar,
  hasFreshProfileAvatar,
  preserveProfileAvatar,
  type ProfileAvatarSnapshot,
} from "./profile-avatar";
import { useAuthorCollection } from "./author-collection";
import { type SourceLanguage } from "./workspace-data";

type AuthorImportPreview = components["schemas"]["AuthorImportPreviewDto"];

type ResolvedXProfile = components["schemas"]["ResolvedXProfileDto"];

export function AuthorCreateDialog({
  onClose,
  onCompleted,
}: {
  onClose: () => void;
  onCompleted: (message: string) => Promise<void>;
}) {
  const user = useAccount();
  const requestStorageKey = `comiku:author-creation:${user.id}`;
  const [previousRequestId] = useState(() => {
    try {
      const stored = sessionStorage.getItem(requestStorageKey);
      return stored &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          stored,
        )
        ? stored
        : null;
    } catch {
      return null;
    }
  });
  const [requestId] = useState(() => previousRequestId ?? crypto.randomUUID());
  const [restoring, setRestoring] = useState(Boolean(previousRequestId));
  const [hasPendingRequest, setHasPendingRequest] = useState(
    Boolean(previousRequestId),
  );
  const ref = useRef<HTMLDialogElement>(null);
  const action = useAction();
  const [displayName, setDisplayName] = useState("");
  const [sourceLanguage, setSourceLanguage] = useState<SourceLanguage>("ja");
  const [status, setStatus] =
    useState<components["schemas"]["AuthorizationStatus"]>("pending");
  const [tags, setTags] = useState<AuthorTagChoice[]>([]);
  const [notes, setNotes] = useState("");
  const [xNotes, setXNotes] = useState("");
  const [pixivNotes, setPixivNotes] = useState("");
  const [xHandle, setXHandle] = useState("");
  const xInput = useRef("");
  const [xProfile, setXProfile] = useState<ResolvedXProfile | null>(null);
  const [profilePlatform, setProfilePlatform] = useState<"x" | "pixiv">("x");
  const [profileSourcePlatform, setProfileSourcePlatform] = useState<
    "x" | "pixiv" | null
  >(null);
  const [pixivUserId, setPixivUserId] = useState("");
  const pixivInput = useRef("");
  const [pixivProfile, setPixivProfile] = useState<
    components["schemas"]["ResolvedPixivProfileDto"] | null
  >(null);
  const capabilities = useQuery({
    queryKey: ["source-capabilities"],
    queryFn: async () => unwrap(await client.GET("/api/authors/sources")),
  });
  const availableSources = capabilities.error ? undefined : capabilities.data;
  const xCollection = useAuthorCollection("x", availableSources);
  const pixivCollection = useAuthorCollection("pixiv", availableSources);
  const [avatar, setAvatar] = useState<File | null>(null);
  const [evidence, setEvidence] = useState<File[]>([]);
  const [preview, setPreview] = useState<AuthorImportPreview | null>(null);
  const [savedAuthorId, setSavedAuthorId] = useState<string | null>(null);
  const progress = useRef({
    authorId: null as string | null,
    avatar: new AuthorImageUpload(),
    evidence: new AuthorImageUpload(),
  });
  const fieldsDisabled = action.busy || restoring || Boolean(savedAuthorId);
  const authorProfile =
    profileSourcePlatform === "x"
      ? xProfile
      : profileSourcePlatform === "pixiv"
        ? pixivProfile
        : null;
  const activeProfile = profilePlatform === "x" ? xProfile : pixivProfile;
  function adoptProfile(
    platform: "x" | "pixiv",
    profile: ProfileAvatarSnapshot,
  ) {
    setDisplayName(profile.displayName);
    if (profile.avatarFileObjectId) {
      setProfileSourcePlatform(platform);
      setAvatar(null);
      progress.current.avatar = new AuthorImageUpload();
      action.setSuccess("昵称和头像已同步，保存后生效");
    } else {
      const retainedAvatar =
        hasFreshProfileAvatar(authorProfile) &&
        (profileSourcePlatform !== platform ||
          canPreserveProfileAvatar(authorProfile, profile));
      if (!retainedAvatar) setProfileSourcePlatform(null);
      action.setSuccess(
        avatar || retainedAvatar
          ? "昵称已同步，头像暂不可用，保留当前头像"
          : "昵称已同步，头像暂不可用",
      );
    }
  }
  function clearRequest() {
    try {
      sessionStorage.removeItem(requestStorageKey);
    } catch {
      /* Storage may be unavailable. */
    }
    setHasPendingRequest(false);
  }
  const recoverCreation = useCallback(async () => {
    const { author } = await unwrap(
      await client.GET("/api/authors/creation-requests/{idempotencyKey}", {
        params: { path: { idempotencyKey: requestId } },
      }),
    );
    if (!author) return null;
    progress.current.authorId = author.id;
    setSavedAuthorId(author.id);
    setNotes(author.notes ?? "");
    if (author.displayName) setDisplayName(author.displayName);
    if (author.sourceLanguage) setSourceLanguage(author.sourceLanguage);
    if (author.authorizationStatus) setStatus(author.authorizationStatus);
    return author;
  }, [requestId]);
  const runCreationAction = action.run;
  useEffect(() => {
    if (!previousRequestId) return;
    let active = true;
    void runCreationAction(async () => {
      await recoverCreation();
    }).finally(() => {
      if (active) setRestoring(false);
    });
    return () => {
      active = false;
    };
  }, [previousRequestId, recoverCreation, runCreationAction]);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function syncProfile() {
    await action.run(async () => {
      const requestedHandle = xHandle;
      const profile = await unwrap(
        await client.POST("/api/authors/x-profile/resolve", {
          body: { handle: xHandle },
        }),
      );
      if (xInput.current !== requestedHandle)
        throw new Error("X 账号已变化，请重新同步。");
      setXProfile((current) => preserveProfileAvatar(current, profile));
      setXHandle(profile.handle);
      xInput.current = profile.handle;
      adoptProfile("x", profile);
    });
  }

  async function syncPixivProfile() {
    await action.run(async () => {
      const requestedId = pixivUserId.trim();
      if (!/^[1-9][0-9]*$/.test(requestedId))
        throw new Error("Pixiv 用户 ID 必须是主页 /users/ 后的数字");
      const profile = await unwrap(
        await client.POST("/api/authors/pixiv-profile/resolve", {
          body: { externalUserId: requestedId },
        }),
      );
      if (
        pixivInput.current.trim() !== requestedId ||
        profile.externalUserId !== requestedId
      )
        throw new Error("Pixiv 用户 ID 已变化或同步结果不匹配，请重新同步。");
      setPixivProfile((current) =>
        preserveProfileAvatar(current, { ...profile, handle: null }),
      );
      adoptProfile("pixiv", { ...profile, handle: null });
    });
  }

  async function downloadTemplate() {
    await action.run(async () => {
      const response = await authenticatedFetch("/api/authors/import-template");
      if (!response.ok) throw new Error("批量导入模板下载失败");
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "comiku-authors.csv";
      anchor.click();
      URL.revokeObjectURL(url);
    });
  }

  async function previewCsv(file: File | undefined) {
    if (!file) return;
    await action.run(async () => {
      const body = new FormData();
      body.append("file", file);
      const result = await unwrap(
        await client.POST("/api/authors/imports/preview", {
          body: body as never,
        }),
      );
      setPreview(result);
    });
  }

  async function confirmCsv() {
    if (!preview || preview.invalidCount) return;
    await action.run(async () => {
      const result = await unwrap(
        await client.POST("/api/authors/imports", {
          body: {
            rows: preview.rows.map(({ errors, ...row }) => {
              void errors;
              return row;
            }),
          },
        }),
      );
      await onCompleted(`已导入 ${result.createdCount} 位作者`);
    });
  }

  async function close() {
    if (action.busy) return;
    if (progress.current.authorId) {
      await onCompleted("作者已保存；附件可在作者详情中补传或核对结果");
      clearRequest();
    } else onClose();
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await action.run(async () => {
      let step = "基础信息";
      try {
        if (!progress.current.authorId) {
          if (xHandle.trim() && !xProfile) {
            throw new Error("请先同步 X 资料，或清空 X @账号后再创建作者");
          }
          if (pixivUserId.trim() && !/^[1-9][0-9]*$/.test(pixivUserId.trim()))
            throw new Error("Pixiv 用户 ID 必须是主页 /users/ 后的数字");
          if ((xProfile || pixivUserId.trim()) && capabilities.isPending)
            throw new Error("采集设置仍在读取，请稍后保存");
          if (xProfile) {
            xCollection.validate();
            xCollection.freeze();
          }
          if (pixivUserId.trim()) {
            pixivCollection.validate();
            pixivCollection.freeze();
          }
          const accounts: components["schemas"]["CreateExternalAccountDto"][] =
            [];
          if (xProfile)
            accounts.push({
              ...(xNotes.trim() ? { notes: xNotes.trim() } : {}),
              platform: "x",
              externalUserId: xProfile.externalUserId,
              handle: xProfile.handle,
              profileUrl: xProfile.profileUrl,
              displayNameSnapshot: xProfile.displayName,
              avatarFileObjectId: xProfile.avatarFileObjectId,
              profileProof: xProfile.profileProof,
              ...xCollection.value,
            });
          if (pixivUserId.trim())
            accounts.push({
              ...(pixivNotes.trim() ? { notes: pixivNotes.trim() } : {}),
              platform: "pixiv",
              externalUserId: pixivUserId.trim(),
              ...(pixivProfile?.externalUserId === pixivUserId.trim()
                ? {
                    displayNameSnapshot: pixivProfile.displayName,
                    avatarFileObjectId: pixivProfile.avatarFileObjectId,
                    profileProof: pixivProfile.profileProof,
                  }
                : {}),
              ...pixivCollection.value,
            });
          // Persist only the opaque request ID. Draft text, profile proofs and files stay in memory.
          try {
            sessionStorage.setItem(requestStorageKey, requestId);
          } catch {
            /* Current form still retains the key. */
          }
          setHasPendingRequest(true);
          let author;
          let result;
          try {
            result = await client.POST("/api/authors", {
              body: {
                displayName,
                ...(profileSourcePlatform && authorProfile?.avatarFileObjectId
                  ? { profileSourcePlatform }
                  : {}),
                ...(notes.trim() ? { notes: notes.trim() } : {}),
                sourceLanguage,
                authorizationStatus: status,
                ...authorTagInput(tags),
                accounts,
                idempotencyKey: requestId,
              },
            });
          } catch (error) {
            // The transaction may have committed before the response was lost.
            author = await recoverCreation().catch(() => null);
            if (!author) throw error;
          }
          author ??= await unwrap(result!);
          progress.current.authorId = author.id;
          setSavedAuthorId(author.id);
        }
        const id = progress.current.authorId;
        const readAuthor = async () =>
          unwrap(
            await client.GET("/api/authors/{id}", { params: { path: { id } } }),
          );
        if (avatar) {
          step = "头像上传";
          const author = await readAuthor();
          await progress.current.avatar.upload(
            {
              purpose: "author_avatar",
              resourceId: id,
              expectedRevision: author.revision,
            },
            [avatar],
          );
          setAvatar(null);
        }
        if (evidence.length) {
          step = "授权凭证上传";
          const author = await readAuthor();
          await progress.current.evidence.upload(
            {
              purpose: "author_evidence",
              resourceId: id,
              expectedRevision: author.revision,
            },
            evidence,
          );
          setEvidence([]);
        }
        step = "刷新作者目录";
        await onCompleted(
          status === "authorized" && !evidence.length
            ? "作者已创建；建议随后补充授权凭证"
            : "作者已创建",
        );
        clearRequest();
      } catch (error) {
        if (!progress.current.authorId) throw error;
        const message =
          error instanceof Error ? error.message : "请求失败，请稍后重试";
        throw new Error(
          `作者已保存；${step}未完成：${message}。${/版本|更新|基线|变化|冲突/.test(message) ? "请先核对作者详情，再继续保存。" : "请继续保存，已完成步骤不会重复。"}`,
          { cause: error },
        );
      }
    });
  }

  return (
    <dialog
      ref={ref}
      className="workspace-business-dialog"
      onCancel={(event) => {
        event.preventDefault();
        void close();
      }}
    >
      <ErrorToast message={action.error} onDismiss={action.clearError} />
      <header>
        <div>
          <span>作者目录</span>
          <h2>新增作者</h2>
        </div>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<X size={16} />}
          disabled={action.busy}
          onClick={() => void close()}
        >
          关闭
        </Button>
      </header>
      <div className="workspace-dialog-actions">
        <Button
          variant="secondary"
          size="sm"
          leadingIcon={<Download size={15} />}
          disabled={fieldsDisabled}
          onClick={() => void downloadTemplate()}
        >
          获取批量导入模板
        </Button>
        <label className="ui-button ui-button--secondary ui-button--sm">
          <Upload size={15} />
          批量导入
          <input
            className="sr-only"
            type="file"
            disabled={fieldsDisabled}
            accept=".csv,text/csv"
            onChange={(event) => void previewCsv(event.target.files?.[0])}
          />
        </label>
      </div>
      {preview ? (
        <section className="workspace-import-preview">
          <p>
            有效 {preview.validCount} 行，错误 {preview.invalidCount} 行。
          </p>
          <div className="workspace-import-table">
            <table>
              <thead>
                <tr>
                  <th>行</th>
                  <th>作者</th>
                  <th>X</th>
                  <th>检查结果</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map((row) => (
                  <tr key={row.row}>
                    <td>{row.row}</td>
                    <td>{row.displayName || "—"}</td>
                    <td>{row.xHandle ? `@${row.xHandle}` : "—"}</td>
                    <td>
                      {row.errors.length ? row.errors.join("；") : "可以导入"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="workspace-dialog-actions">
            <Button variant="ghost" onClick={() => setPreview(null)}>
              返回单个新增
            </Button>
            <Button
              disabled={Boolean(preview.invalidCount)}
              loading={action.busy}
              onClick={() => void confirmCsv()}
            >
              确认整批导入
            </Button>
          </div>
        </section>
      ) : (
        <form
          className="workspace-stacked-form"
          onSubmit={(event) => void create(event)}
        >
          <fieldset className="workspace-file-fields workspace-author-platform-fields">
            <legend>平台账号（可选）</legend>
            <div
              className="workspace-tabs"
              role="tablist"
              aria-label="资料同步平台"
            >
              {(["x", "pixiv"] as const).map((platform) => (
                <button
                  key={platform}
                  id={`author-profile-tab-${platform}-${requestId}`}
                  type="button"
                  role="tab"
                  aria-controls={`author-profile-panel-${requestId}`}
                  aria-selected={profilePlatform === platform}
                  tabIndex={profilePlatform === platform ? 0 : -1}
                  className={profilePlatform === platform ? "is-active" : ""}
                  disabled={fieldsDisabled}
                  onClick={() => setProfilePlatform(platform)}
                  onKeyDown={(event) => {
                    if (
                      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                        event.key,
                      )
                    )
                      return;
                    event.preventDefault();
                    const next =
                      event.key === "Home"
                        ? "x"
                        : event.key === "End"
                          ? "pixiv"
                          : profilePlatform === "x"
                            ? "pixiv"
                            : "x";
                    setProfilePlatform(next);
                    document
                      .getElementById(`author-profile-tab-${next}-${requestId}`)
                      ?.focus();
                  }}
                >
                  {platform === "x" ? "X" : "Pixiv"}
                </button>
              ))}
            </div>
            <div
              role="tabpanel"
              id={`author-profile-panel-${requestId}`}
              aria-labelledby={`author-profile-tab-${profilePlatform}-${requestId}`}
            >
              <TextField
                label={profilePlatform === "x" ? "X @账号" : "Pixiv 用户 ID"}
                disabled={fieldsDisabled}
                hint={
                  profilePlatform === "pixiv"
                    ? "主页 /users/123456 中的数字；不是登录账号名。"
                    : undefined
                }
                inputMode={profilePlatform === "pixiv" ? "numeric" : undefined}
                pattern={
                  profilePlatform === "pixiv" ? "[1-9][0-9]*" : undefined
                }
                value={profilePlatform === "x" ? xHandle : pixivUserId}
                onChange={(event) => {
                  if (profilePlatform === "x") {
                    xInput.current = event.target.value;
                    setXHandle(event.target.value);
                    setXProfile(null);
                  } else {
                    pixivInput.current = event.target.value;
                    setPixivUserId(event.target.value);
                    setPixivProfile(null);
                  }
                  if (profileSourcePlatform === profilePlatform)
                    setProfileSourcePlatform(null);
                }}
                action={
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={
                      profilePlatform === "pixiv"
                        ? "同步 Pixiv 昵称和头像"
                        : undefined
                    }
                    loading={action.busy}
                    disabled={
                      fieldsDisabled ||
                      (profilePlatform === "x"
                        ? !xHandle.trim()
                        : !/^[1-9][0-9]*$/.test(pixivUserId.trim()))
                    }
                    onClick={() =>
                      void (profilePlatform === "x"
                        ? syncProfile()
                        : syncPixivProfile())
                    }
                  >
                    同步昵称和头像
                  </Button>
                }
              />
              {activeProfile && (
                <p className="workspace-profile-sync">
                  <strong>
                    {profilePlatform === "x"
                      ? `@${activeProfile.handle}`
                      : activeProfile.externalUserId}
                  </strong>
                  <span>{activeProfile.displayName}</span>
                </p>
              )}
              {(profilePlatform === "x"
                ? xHandle.trim()
                : pixivUserId.trim()) && (
                <>
                  <AuthorCollectionFields
                    value={
                      (profilePlatform === "x" ? xCollection : pixivCollection)
                        .value
                    }
                    modes={
                      (profilePlatform === "x" ? xCollection : pixivCollection)
                        .modes
                    }
                    onChange={
                      (profilePlatform === "x" ? xCollection : pixivCollection)
                        .change
                    }
                    disabled={fieldsDisabled}
                    prefix={profilePlatform === "x" ? "X " : "Pixiv "}
                  />
                  <label className="ui-field">
                    <span className="ui-field__label">
                      {profilePlatform === "x" ? "X" : "Pixiv"} 账号备注（可选）
                    </span>
                    <span className="ui-field__control">
                      <textarea
                        rows={3}
                        maxLength={2000}
                        disabled={fieldsDisabled}
                        value={profilePlatform === "x" ? xNotes : pixivNotes}
                        onChange={(event) =>
                          (profilePlatform === "x" ? setXNotes : setPixivNotes)(
                            event.target.value,
                          )
                        }
                      />
                    </span>
                  </label>
                </>
              )}
            </div>
          </fieldset>
          <ImagePicker
            label="作者头像"
            variant="avatar"
            avatarFallback={<Avatar name={displayName} size="lg" />}
            currentAvatar={
              <Avatar
                name={displayName}
                src={authorProfile?.avatarUrl ?? undefined}
                size="lg"
              />
            }
            avatarField={
              <TextField
                required
                label="作者昵称"
                disabled={fieldsDisabled}
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            }
            files={avatar ? [avatar] : []}
            onChange={(files) => {
              setAvatar(files[0] ?? null);
              progress.current.avatar = new AuthorImageUpload();
            }}
            maxFileSize={5 * 1024 * 1024}
            disabled={action.busy || progress.current.avatar.locked}
          />
          <div className="account-form-row">
            <SelectField
              label="作者母语"
              disabled={fieldsDisabled}
              value={sourceLanguage}
              onValueChange={(value) =>
                setSourceLanguage(value as SourceLanguage)
              }
            >
              <option value="ja">日语</option>
              <option value="ko">韩语</option>
              <option value="en">英语</option>
            </SelectField>
            <SelectField
              label="授权状态"
              disabled={fieldsDisabled}
              value={status}
              onValueChange={(value) => setStatus(value as typeof status)}
            >
              <option value="pending">待确认</option>
              <option value="authorized">已授权</option>
              <option value="expired">已过期</option>
              <option value="revoked">已撤销</option>
            </SelectField>
          </div>
          <AuthorTagPicker
            disabled={fieldsDisabled}
            value={tags}
            onChange={setTags}
          />
          <label className="ui-field">
            <span className="ui-field__label">作者备注（可选）</span>
            <span className="ui-field__control">
              <textarea
                rows={3}
                maxLength={2000}
                disabled={fieldsDisabled}
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
              />
            </span>
          </label>
          {savedAuthorId && (
            <p className="account-success" role="status">
              作者已保存。 账号已保存；头像和授权凭证可稍后在详情中补传。
              <Link to={`/authors/${savedAuthorId}`}>打开作者详情</Link>
            </p>
          )}
          <ImagePicker
            label="授权凭证（可多张）"
            multiple
            files={evidence}
            onChange={(files) => {
              setEvidence(files);
              progress.current.evidence = new AuthorImageUpload();
            }}
            disabled={action.busy || progress.current.evidence.locked}
          />
          {hasPendingRequest && !savedAuthorId && (
            <p role="status">
              保留了本次保存标识。刷新后可检查保存结果；草稿和图片需重新选择。
            </p>
          )}
          <Feedback success={action.success} />
          <div className="workspace-dialog-actions">
            {hasPendingRequest && !savedAuthorId && (
              <Button
                type="button"
                variant="secondary"
                disabled={action.busy || restoring}
                onClick={() =>
                  void action.run(async () => {
                    const author = await recoverCreation();
                    action.setSuccess(
                      author
                        ? "已恢复保存结果，可继续上传附件"
                        : "尚未查到已保存结果，请使用本次标识重试保存",
                    );
                  })
                }
              >
                检查保存结果
              </Button>
            )}
            {savedAuthorId &&
              (progress.current.avatar.resultUnknown ||
                progress.current.evidence.resultUnknown) && (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={action.busy}
                  onClick={() =>
                    void action.run(async () => {
                      const latest = await unwrap(
                        await client.GET("/api/authors/{id}/managed", {
                          params: { path: { id: savedAuthorId } },
                        }),
                      );
                      const attachments = await unwrap(
                        await client.GET(
                          "/api/authors/{id}/authorization-evidence",
                          { params: { path: { id: savedAuthorId } } },
                        ),
                      );
                      queryClient.setQueryData(
                        ["managed-author", savedAuthorId],
                        latest,
                      );
                      queryClient.setQueryData(
                        ["author-evidence", savedAuthorId],
                        attachments,
                      );
                      if (progress.current.avatar.resetUnknown())
                        setAvatar(null);
                      if (progress.current.evidence.resetUnknown())
                        setEvidence([]);
                      action.setSuccess(
                        "已核对作者资料，请重新选择需要补传的文件",
                      );
                    })
                  }
                >
                  核对后重新选择文件
                </Button>
              )}
            <Button type="submit" loading={action.busy}>
              {savedAuthorId ? "继续保存" : "保存作者"}
            </Button>
            {savedAuthorId &&
              !progress.current.avatar.locked &&
              !progress.current.evidence.locked && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={action.busy}
                  onClick={() => void close()}
                >
                  稍后补传
                </Button>
              )}
          </div>
        </form>
      )}
    </dialog>
  );
}
