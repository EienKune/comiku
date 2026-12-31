import { useImageVisibility } from "../../components/use-image-visibility";
import { selectChoices } from "../../components/select-options";
import { MAX_TYPESET_IMAGES } from "./typeset-limits";
import { FilePickerButton } from "../../components/ImagePicker";
import { useConfirmation } from "../../components/use-confirmation";
import {
  prepareLocalTypesetImages,
  releaseLocalTypesetImages,
  type LocalTypesetImage,
} from "./typeset-local-files";
import { uploadTypesetFiles } from "./typeset-upload-transfer";
import { collaborationRequest } from "./collaboration-request";
import { TypesetCurrentImageTools } from "./TypesetCurrentImageTools";
import { useImageUrl } from "../../components/use-image-url";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { components } from "@comiku/api-client";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ImageIcon,
  Images,
  Upload,
} from "lucide-react";
import {
  Badge,
  Button,
  EmptyState,
  SelectField,
  Surface,
  TextField,
} from "../../components/ui";
import { isDisplayableImageUrl } from "../../components/media-url";
import { useAccount } from "../account/account-context";
import { client, queryClient, unwrap } from "../account/api";
import { Feedback } from "../account/forms";
import { useAction } from "../account/use-action";
import { type WorkDetail, dateTime, useApiQuery } from "./workspace-data";
import { ReviewStageNotice } from "./ReviewStageNotice";

type TypesetVersion = components["schemas"]["TypesetVersionDto"];

type TypesetVersionList = components["schemas"]["TypesetVersionListDto"];

function orderTypesetFiles(files: File[]) {
  const numbered = files.map((file, index) => {
    const match = file.name.replace(/\.[^.]+$/, "").match(/-(\d+)$/);
    return { file, index, number: match ? Number(match[1]) : null };
  });
  if (
    files.length > 1 &&
    numbered.every((item) => item.number !== null) &&
    new Set(numbered.map((item) => item.number)).size === files.length
  ) {
    return numbered
      .sort(
        (left, right) =>
          left.number! - right.number! ||
          left.file.name.localeCompare(right.file.name) ||
          left.index - right.index,
      )
      .map((item) => item.file);
  }
  return files;
}

function TypesetVersionImage({
  workId,
  versionId,
  image,
  onPreview,
}: {
  workId: string;
  versionId: string;
  image: TypesetVersion["images"][number];
  onPreview: () => void;
}) {
  const { ref, visible } = useImageVisibility<HTMLButtonElement>();
  const query = useImageUrl(
    ["thumbnail", "typeset-version-image", workId, versionId, image.id],
    async () =>
      unwrap(
        await client.GET(
          "/api/works/{workId}/typeset/versions/{versionId}/images/{imageId}/url",
          {
            params: {
              path: { workId, versionId, imageId: image.id },
              query: { variant: "thumbnail" },
            },
          },
        ),
      ),
    visible,
  );
  const safe = isDisplayableImageUrl(query.data?.url);
  return (
    <button
      type="button"
      ref={ref}
      className="workspace-typeset-image"
      aria-label={`预览成图第 ${image.orderIndex + 1} 页`}
      onClick={onPreview}
    >
      {safe ? (
        <img
          loading="lazy"
          src={query.data!.url!}
          alt={`成图第 ${image.orderIndex + 1} 页`}
        />
      ) : (
        <ImageIcon />
      )}
      <span>{image.orderIndex + 1}</span>
    </button>
  );
}

export function TypesetVersionPanel({
  work,
  canManage,
  canUpload,
  canCancelSubmission = false,
  reviewSnapshotVersionId,
  onUpdated,
  onWorkUpdated,
}: {
  work: WorkDetail;
  canManage: boolean;
  canUpload: boolean;
  canCancelSubmission?: boolean;
  reviewSnapshotVersionId?: string | null;
  onUpdated: () => Promise<unknown>;
  onWorkUpdated: (work: WorkDetail) => Promise<unknown>;
}) {
  const action = useAction();
  const currentUser = useAccount();
  const awaitingHandoff =
    canManage &&
    !canUpload &&
    !work.typesetHandoffStartedAt &&
    ["pending_typeset", "typesetting"].includes(work.workflowStatus) &&
    currentUser.roles.includes("typesetter") &&
    work.participants.some(
      (participant) =>
        participant.userId === currentUser.id &&
        participant.stage === "typeset" &&
        !participant.leftAt &&
        !participant.submittedAt,
    );
  const [files, setFiles] = useState<File[]>([]);
  const localTypesetFiles = useRef<LocalTypesetImage[]>([]);
  const localByFile = new Map(
    localTypesetFiles.current.map((image) => [image.file, image]),
  );
  const typesetFileKey = (file: File) => localByFile.get(file)?.id ?? "";
  const singleUpload = useRef<{ files: File[]; sessionId?: string } | null>(
    null,
  );
  const singleUploadKeys = useRef(new Map<string, string>());
  useEffect(
    () => () => releaseLocalTypesetImages(localTypesetFiles.current),
    [],
  );
  const [sourceImageIds, setSourceImageIds] = useState<Record<string, string>>(
    {},
  );
  const sourceChoices = files.length
    ? selectChoices([
        { value: "", label: "不关联" },
        ...work.images.map((image, index) => ({
          value: image.id,
          label: `原图第 ${index + 1} 页`,
        })),
      ])
    : undefined;
  const usedSources = new Set(Object.values(sourceImageIds));
  const [mode, setMode] = useState<"new_version" | "replace_current">(
    "new_version",
  );
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<{
    versionId: string;
    imageIndex: number;
  } | null>(null);
  const query = useApiQuery(["typeset-versions", work.id], async () =>
    unwrap(
      await client.GET("/api/works/{workId}/typeset/versions", {
        params: { path: { workId: work.id } },
      }),
    ),
  );
  const versions = query.data;
  const confirmation = useConfirmation([
    work.id,
    work.revision,
    versions?.workRevision,
    canManage,
    canUpload,
    canCancelSubmission,
    action.busy,
    files,
    sourceImageIds,
    mode,
    note,
  ]);
  const previewVersion = versions?.items.find(
    (version) => version.id === preview?.versionId,
  );
  const previewImage =
    preview === null ? undefined : previewVersion?.images[preview.imageIndex];

  async function finish(result: TypesetVersionList, message: string) {
    queryClient.setQueryData(["typeset-versions", work.id], result);
    await onUpdated();
    action.setSuccess(message);
  }

  function moveFile(index: number, offset: number) {
    setFiles((current) => {
      const nextIndex = index + offset;
      if (nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
  }

  async function uploadVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!files.length || !versions || action.busy) return;
    const formElement = event.currentTarget;
    if (
      mode === "replace_current" &&
      !(await confirmation.confirm({
        title: "替换当前成图版本？",
        description: "替换会创建新的不可变版本，并把当前版本放入 30 天回收期。",
        confirmLabel: "替换当前版本",
        danger: true,
      }))
    ) {
      return;
    }
    await action.run(async () => {
      const selected = localTypesetFiles.current.filter((image) =>
        files.includes(image.file),
      );
      if (!selected.length) throw new Error("请重新选择本地成图");
      const stableFiles = selected.map((image) => image.file);
      if (
        !singleUpload.current ||
        singleUpload.current.files.length !== stableFiles.length ||
        singleUpload.current.files.some(
          (file, index) => file !== stableFiles[index],
        )
      )
        singleUpload.current = { files: stableFiles };
      const pending = singleUpload.current;
      const session = await uploadTypesetFiles(pending.files, {
        requireComplete: true,
        sessionId: pending.sessionId,
        onSession: (session) => {
          pending.sessionId = session.id;
        },
      });
      const remote = session.files.flatMap((file) => file.images);
      if (remote.length !== selected.length)
        throw new Error("文件校验结果不完整，请重试保存");
      const orderedIds = files.map(
        (file) => remote[selected.findIndex((image) => image.file === file)].id,
      );
      const body = {
        sessionId: session.id,
        imageIds: orderedIds,
        sourceImageIds: files.map(
          (file) => sourceImageIds[typesetFileKey(file)] || null,
        ),
        mode,
        ...(note.trim() ? { note: note.trim() } : {}),
      };
      const signature = JSON.stringify(body);
      const key =
        singleUploadKeys.current.get(signature) ?? crypto.randomUUID();
      singleUploadKeys.current.set(signature, key);
      const result = await collaborationRequest<TypesetVersionList>(
        `/api/works/${work.id}/typeset/versions/from-session`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...body,
            expectedRevision: versions.workRevision,
            idempotencyKey: key,
          }),
        },
      );
      setFiles([]);
      releaseLocalTypesetImages(localTypesetFiles.current);
      localTypesetFiles.current = [];
      singleUpload.current = null;
      setSourceImageIds({});
      setNote("");
      formElement.reset();
      await finish(result, `已上传成图版本 v${result.items[0].versionNumber}`);
    });
  }

  async function selectVersion(version: TypesetVersion) {
    if (!versions || version.isCurrent) return;
    await action.run(async () => {
      const result = await unwrap(
        await client.POST(
          "/api/works/{workId}/typeset/versions/{versionId}/select",
          {
            params: {
              path: { workId: work.id, versionId: version.id },
            },
            body: {
              expectedRevision: versions.workRevision,
              idempotencyKey: crypto.randomUUID(),
            },
          },
        ),
      );
      await finish(result, `已切换到成图版本 v${version.versionNumber}`);
    });
  }

  async function deleteVersion(version: TypesetVersion) {
    if (!versions) return;
    const message = version.isCurrent
      ? "这是当前成图版本。删除后作品将暂时没有当前成图，确定继续吗？"
      : `删除成图版本 v${version.versionNumber}？30 天内仍可恢复。`;
    if (
      !(await confirmation.confirm({
        title: `删除成图版本 v${version.versionNumber}？`,
        description: message,
        confirmLabel: "删除版本",
        danger: true,
      }))
    )
      return;
    await action.run(async () => {
      const result = await unwrap(
        await client.POST(
          "/api/works/{workId}/typeset/versions/{versionId}/delete",
          {
            params: {
              path: { workId: work.id, versionId: version.id },
            },
            body: {
              expectedRevision: versions.workRevision,
              idempotencyKey: crypto.randomUUID(),
              clearCurrent: version.isCurrent,
            },
          },
        ),
      );
      await finish(result, `成图版本 v${version.versionNumber} 已进入回收期`);
    });
  }

  async function restoreVersion(version: TypesetVersion) {
    if (!versions) return;
    await action.run(async () => {
      const result = await unwrap(
        await client.POST(
          "/api/works/{workId}/typeset/versions/{versionId}/restore",
          {
            params: {
              path: { workId: work.id, versionId: version.id },
            },
            body: {
              expectedRevision: versions.workRevision,
              idempotencyKey: crypto.randomUUID(),
            },
          },
        ),
      );
      await finish(
        result,
        `成图版本 v${version.versionNumber} 已恢复到可选版本列表`,
      );
    });
  }

  async function submitTypeset() {
    if (!versions?.currentVersionId) return;
    if (
      !(await confirmation.confirm({
        title: "提交嵌字阶段？",
        description: "请确认当前成图版本已经完整，可以交给运营发布。",
        confirmLabel: "提交嵌字",
      }))
    ) {
      return;
    }
    await action.run(async () => {
      const updated = await unwrap(
        await client.POST("/api/works/{id}/stages/submit", {
          params: { path: { id: work.id } },
          body: {
            stage: "typeset",
            expectedRevision: versions.workRevision,
            expectedEditorEpoch: work.editorEpoch,
            idempotencyKey: crypto.randomUUID(),
          },
        }),
      );
      await onWorkUpdated(updated);
      action.setSuccess("嵌字阶段已完成，作品已进入待发布");
    });
  }

  async function cancelTypesetSubmission() {
    if (
      !(await confirmation.confirm({
        title: "取消嵌字提交？",
        description:
          "作品将回到嵌字中，原负责人恢复编辑资格，当前成图和历史提交记录都会保留。",
        confirmLabel: "取消提交",
        danger: true,
      }))
    ) {
      return;
    }
    await action.run(async () => {
      const updated = await unwrap(
        await client.POST("/api/works/{id}/stages/submission/cancel", {
          params: { path: { id: work.id } },
          body: {
            stage: "typeset",
            expectedRevision: work.revision,
            expectedEditorEpoch: work.editorEpoch,
            idempotencyKey: crypto.randomUUID(),
          },
        }),
      );
      await onWorkUpdated(updated);
      await query.refetch();
      action.setSuccess("已取消嵌字提交，可以继续整理成图版本");
    });
  }

  return (
    <Surface className="workspace-panel workspace-typeset-versions">
      {confirmation.dialog}
      <div className="workspace-panel-heading">
        <div>
          <h2>成图版本</h2>
          <p>每次上传形成不可变版本；覆盖当前版本也会保留 30 天恢复期。</p>
        </div>
        {versions?.currentVersionId && (
          <Badge tone="success">已有当前成图</Badge>
        )}
      </div>
      {work.workflowStatus === "pending_publish" && (
        <p className="workspace-muted">
          当前成图已交齐。可直接修订完整成图；替换当前图后仍保持待发布。
        </p>
      )}
      {canCancelSubmission &&
        work.workflowStatus === "pending_publish" &&
        work.reviewStatus === "normal" && (
          <Button
            variant="secondary"
            loading={action.busy}
            onClick={() => void cancelTypesetSubmission()}
          >
            取消嵌字提交
          </Button>
        )}
      <ReviewStageNotice
        work={work}
        message="可以继续上传和整理修正版供复核；审核解决前不能确认嵌字完成。"
      />
      {awaitingHandoff && (
        <div className="workspace-file-field">
          <FilePickerButton
            label="选择成图或 ZIP"
            inputLabel="成图图片"
            accept="image/png,image/jpeg,image/webp,.zip"
            disabled
            onFiles={() => {}}
          />
          <p className="workspace-muted">
            先下载交接包并开始嵌字，再到这里上传成图。
          </p>
        </div>
      )}
      {canUpload && (
        <form
          className="workspace-typeset-upload"
          onSubmit={(event) => void uploadVersion(event)}
        >
          <div className="workspace-file-field">
            <FilePickerButton
              label="选择成图或 ZIP"
              inputLabel="成图图片"
              accept="image/png,image/jpeg,image/webp,.zip"
              multiple
              disabled={action.busy}
              onFiles={(chosen) =>
                void action.run(async () => {
                  const images = await prepareLocalTypesetImages(chosen);
                  releaseLocalTypesetImages(localTypesetFiles.current);
                  localTypesetFiles.current = images;
                  setFiles(
                    orderTypesetFiles(images.map((image) => image.file)),
                  );
                  singleUpload.current = null;
                  setSourceImageIds({});
                })
              }
            />
            <small>
              可加入说明图，成图数量和尺寸可与原图不同。每版 1–
              {MAX_TYPESET_IMAGES} 张，每张最多 25 MiB，合计最多 1 GiB。
            </small>
          </div>
          <SelectField
            label="上传方式"
            value={mode}
            onValueChange={(value) => setMode(value as typeof mode)}
          >
            <option value="new_version">新增版本</option>
            <option
              value="replace_current"
              disabled={!versions?.currentVersionId}
            >
              替换当前版本并保留旧版
            </option>
          </SelectField>
          <TextField
            label="版本说明（可选）"
            value={note}
            maxLength={1000}
            onChange={(event) => setNote(event.target.value)}
          />
          {files.length > 0 && (
            <div className="workspace-typeset-file-order">
              <strong>页序预览 · {files.length} 页</strong>
              <p>
                末尾带完整 -1/-01
                编号时已自动排序；其余文件按当前顺序提交，可手动调整。
              </p>
              <ol>
                {files.map((file, index) => (
                  <li key={`${file.name}-${file.lastModified}-${index}`}>
                    <img
                      src={localByFile.get(file)?.localUrl}
                      alt={file.name}
                      loading="lazy"
                    />
                    <span>
                      {index + 1}. {file.name}
                    </span>
                    <SelectField
                      label="来源原图（可选）"
                      value={sourceImageIds[typesetFileKey(file)] ?? ""}
                      onValueChange={(value) =>
                        setSourceImageIds((current) => ({
                          ...current,
                          [typesetFileKey(file)]: value,
                        }))
                      }
                      choices={sourceChoices}
                      isOptionDisabled={(id) =>
                        !!id &&
                        usedSources.has(id) &&
                        sourceImageIds[typesetFileKey(file)] !== id
                      }
                    />
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`上移 ${file.name}`}
                        disabled={index === 0}
                        onClick={() => moveFile(index, -1)}
                      >
                        <ArrowUp size={15} />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`下移 ${file.name}`}
                        disabled={index === files.length - 1}
                        onClick={() => moveFile(index, 1)}
                      >
                        <ArrowDown size={15} />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`移除 ${file.name}`}
                        disabled={action.busy}
                        onClick={() =>
                          setFiles((current) =>
                            current.filter((item) => item !== file),
                          )
                        }
                      >
                        移除
                      </Button>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          )}
          <Button
            type="submit"
            loading={action.busy}
            disabled={
              !versions || files.length < 1 || files.length > MAX_TYPESET_IMAGES
            }
            leadingIcon={<Upload size={16} />}
          >
            上传成图版本
          </Button>
          {action.error && files.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await query.refetch();
                  await onUpdated();
                  action.setSuccess("状态已刷新，请核对当前页序后保存现有文件");
                })
              }
            >
              刷新状态并重新确认
            </Button>
          )}
        </form>
      )}
      {!canUpload && work.workflowStatus === "typesetting" && (
        <p className="workspace-muted">
          {work.typesetHandoffStartedAt
            ? "当前账号可查看版本；加入本作品嵌字阶段后才能上传。"
            : "请先由嵌字成员取得统一交接包，再上传成图。"}
        </p>
      )}
      <Feedback error={action.error} success={action.success} />
      {query.isPending ? (
        <p className="workspace-muted">正在读取成图版本…</p>
      ) : query.isError ? (
        <p className="account-error">{query.error.message}</p>
      ) : Array.isArray(versions?.items) && versions.items.length ? (
        <div className="workspace-typeset-version-list">
          {versions.items.map((version) => (
            <article
              className={version.deletedAt ? "is-deleted" : ""}
              key={version.id}
            >
              <header>
                <div>
                  <h3>版本 v{version.versionNumber}</h3>
                  <p>
                    {version.uploadedByName} · {dateTime(version.createdAt)}
                  </p>
                </div>
                <div className="workspace-version-badges">
                  {version.isCurrent && <Badge tone="success">当前版本</Badge>}
                  {version.needsTextReview && (
                    <Badge tone="warning">旧文本 · 待复核</Badge>
                  )}
                  {version.id === reviewSnapshotVersionId && (
                    <Badge tone="warning">审核发起时版本</Badge>
                  )}
                  {version.deletedAt && <Badge tone="warning">回收期</Badge>}
                </div>
              </header>
              {version.note && <p>{version.note}</p>}
              <div className="workspace-typeset-image-grid">
                {version.images.map((image) => (
                  <TypesetVersionImage
                    workId={work.id}
                    versionId={version.id}
                    image={image}
                    key={image.id}
                    onPreview={() =>
                      setPreview({
                        versionId: version.id,
                        imageIndex: version.images.findIndex(
                          (item) => item.id === image.id,
                        ),
                      })
                    }
                  />
                ))}
              </div>
              <footer>
                <small>
                  {version.deletedAt
                    ? version.purgeAfter &&
                      new Date(version.purgeAfter).getTime() > Date.now()
                      ? `可恢复至 ${dateTime(version.purgeAfter)}`
                      : "恢复期已结束，等待生命周期任务清理"
                    : `${version.images.length} 页${version.automaticallySorted ? " · 已按编号自动排序" : " · 使用确认后的页序"}`}
                </small>
                {canManage && work.workflowStatus === "typesetting" && (
                  <div className="workspace-inline-actions">
                    {version.deletedAt ? (
                      version.purgeAfter &&
                      new Date(version.purgeAfter).getTime() > Date.now() ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={action.busy}
                          onClick={() => void restoreVersion(version)}
                        >
                          恢复到版本列表
                        </Button>
                      ) : null
                    ) : (
                      <>
                        {!version.isCurrent && !version.needsTextReview && (
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={action.busy}
                            onClick={() => void selectVersion(version)}
                          >
                            设为当前
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={action.busy}
                          onClick={() => void deleteVersion(version)}
                        >
                          删除
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </footer>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<Images />}
          title="还没有成图版本"
          description="下载交接材料并完成嵌字后，在这里上传全部页面。"
        />
      )}
      {canUpload &&
        versions?.currentVersionId &&
        work.reviewStatus === "normal" && (
          <div className="workspace-typeset-submit">
            <div>
              <strong>
                {versions.items.find((v) => v.isCurrent)?.needsTextReview
                  ? "当前成图仍需对照新文本复核"
                  : "当前版本已经可用于交付"}
              </strong>
              <p>确认完成后进入待发布。</p>
            </div>
            <Button
              loading={action.busy}
              disabled={Boolean(
                versions.items.find((v) => v.isCurrent)?.needsTextReview,
              )}
              onClick={() => void submitTypeset()}
            >
              <CheckCircle2 size={16} />
              确认嵌字完成
            </Button>
          </div>
        )}
      {preview && previewVersion && previewImage && (
        <section aria-label="成图查看">
          <div className="workspace-inline-actions">
            <Button variant="secondary" onClick={() => setPreview(null)}>
              关闭对比
            </Button>
            <Button
              variant="secondary"
              disabled={preview.imageIndex === 0}
              onClick={() =>
                setPreview({ ...preview, imageIndex: preview.imageIndex - 1 })
              }
            >
              上一张
            </Button>
            <span>
              第 {preview.imageIndex + 1} / {previewVersion.images.length} 张
            </span>
            <Button
              variant="secondary"
              disabled={preview.imageIndex === previewVersion.images.length - 1}
              onClick={() =>
                setPreview({ ...preview, imageIndex: preview.imageIndex + 1 })
              }
            >
              下一张
            </Button>
          </div>
          <TypesetCurrentImageTools
            workId={work.id}
            versionId={previewVersion.id}
            versionImages={previewVersion.images}
            imageId={previewImage.id}
            workImageId={previewImage.workImageId}
            images={work.images}
            revision={work.revision}
            canReplace={
              previewVersion.isCurrent &&
              work.workflowStatus === "pending_publish" &&
              work.reviewStatus === "normal" &&
              currentUser.roles.includes("typesetter") &&
              work.participants.some(
                (person) =>
                  person.stage === "typeset" &&
                  person.userId === currentUser.id &&
                  !person.leftAt,
              )
            }
          />
        </section>
      )}
    </Surface>
  );
}
