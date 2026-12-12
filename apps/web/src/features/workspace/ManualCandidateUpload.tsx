import {
  ManualUploadCheckpoints,
  type ManualCandidateDraft,
} from "./manual-upload-checkpoints";
import { pollTransfer } from "./transfers-api";
import { useImageUrl } from "../../components/use-image-url";
import { ImagePicker } from "../../components/ImagePicker";
import { type ToastNotice } from "../../components/ErrorToast";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { components } from "@comiku/api-client";
import { ImageIcon, Upload } from "lucide-react";
import {
  Badge,
  Button,
  SelectField,
  Surface,
  TextField,
} from "../../components/ui";
import { authenticatedFetch, client, unwrap } from "../account/api";
import { Feedback } from "../account/forms";
import { useAction } from "../account/use-action";
import { AuthorPicker } from "./AuthorPicker";
import { type Candidate } from "./workspace-data";

type CandidateUploadSession =
  components["schemas"]["CandidateUploadSessionDto"];

type CandidateUploadContentType =
  components["schemas"]["CandidateUploadFileDto"]["contentType"];

function CandidateMediaThumbnail({
  candidateId,
  media,
}: {
  candidateId: string;
  media: Candidate["media"][number];
}) {
  const query = useImageUrl(
    ["thumbnail", "candidate-media", candidateId, media.id],
    async () =>
      unwrap(
        await client.GET("/api/candidates/{candidateId}/media/{mediaId}/url", {
          params: {
            path: { candidateId, mediaId: media.id },
            query: { variant: "thumbnail" },
          },
        }),
      ),
  );
  const sourceName = media.externalMediaId.replace(/^\d+:/, "");
  return (
    <div className="candidate-order-item">
      <div className="candidate-order-preview">
        {query.data?.url ? (
          <img src={query.data.url} alt="" loading="lazy" />
        ) : (
          <ImageIcon aria-hidden="true" />
        )}
      </div>
      <span title={sourceName}>{sourceName}</span>
    </div>
  );
}

const pendingCandidateUploadSessionKey =
  "comiku.pending-candidate-upload-session";

function storedCandidateUploadSessionId() {
  try {
    return window.localStorage.getItem(pendingCandidateUploadSessionKey);
  } catch {
    return null;
  }
}

function storeCandidateUploadSessionId(id: string | null) {
  try {
    if (id) window.localStorage.setItem(pendingCandidateUploadSessionKey, id);
    else window.localStorage.removeItem(pendingCandidateUploadSessionKey);
  } catch {
    // Upload still works when browser storage is unavailable.
  }
}

function uploadSessionSummary(result: CandidateUploadSession) {
  const created = result.items.filter((item) => item.status === "created");
  const failed = result.items.filter((item) => item.status === "failed");
  return failed.length
    ? `已创建 ${created.length} 个候选组，${failed.length} 个文件失败：${failed
        .map((item) => item.sourceName + "（" + item.message + "）")
        .join("；")}`
    : `已创建 ${created.length} 个候选组`;
}

export function ManualCandidateUpload({
  onUploaded,
  onClose,
  onImportNotice,
}: {
  onUploaded: () => Promise<unknown>;
  onClose: () => void;
  onImportNotice: (notice: ToastNotice | null) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const action = useAction();
  const [authorId, setAuthorId] = useState("");
  const [text, setText] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState("");
  const [uploadProblems, setUploadProblems] = useState<Record<string, string>>(
    {},
  );
  const [destination, setDestination] = useState<"direct" | "candidate">(
    "direct",
  );
  const [completed, setCompleted] = useState<CandidateUploadSession | null>(
    null,
  );
  const checkpoints = useRef(new ManualUploadCheckpoints());
  const [drafts, setDrafts] = useState<Record<string, ManualCandidateDraft>>(
    {},
  );
  const [recoverableSessionId, setRecoverableSessionId] = useState(
    storedCandidateUploadSessionId,
  );
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    return () => {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    };
  }, []);

  function applyCompletedSession(result: CandidateUploadSession) {
    setCompleted(result);
    setDrafts(
      Object.fromEntries(
        result.items.flatMap((item) =>
          item.candidate
            ? [
                [
                  item.candidate.id,
                  {
                    authorId: item.candidate.authorId,
                    text: item.candidate.text ?? "",
                    sourceUrl: item.candidate.externalPostUrl ?? "",
                    media: item.candidate.media,
                  },
                ],
              ]
            : [],
        ),
      ),
    );
    storeCandidateUploadSessionId(null);
    setRecoverableSessionId(null);
    setProgress("");
    action.setSuccess(`${uploadSessionSummary(result)}，请确认入库目标`);
  }

  function contentType(file: File): CandidateUploadContentType {
    if (
      ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type)
    ) {
      return file.type as CandidateUploadContentType;
    }
    if (file.name.toLowerCase().endsWith(".zip")) return "application/zip";
    const extension = file.name.toLowerCase().split(".").at(-1);
    const inferred = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      gif: "image/gif",
    }[extension ?? ""];
    if (!inferred) throw new Error(`无法识别文件类型：${file.name}`);
    return inferred as CandidateUploadContentType;
  }

  async function checksum(file: File) {
    const bytes =
      typeof file.arrayBuffer === "function"
        ? await file.arrayBuffer()
        : await new Promise<ArrayBuffer>((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () =>
              reject(new Error(`无法读取文件：${file.name}`));
            reader.onload = () => {
              if (reader.result instanceof ArrayBuffer) resolve(reader.result);
              else reject(new Error(`无法读取文件：${file.name}`));
            };
            reader.readAsArrayBuffer(file);
          });
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  async function finishSession(sessionId: string) {
    const queued = await unwrap(
      await client.POST("/api/candidates/upload-sessions/{id}/finalize", {
        params: { path: { id: sessionId } },
      }),
    );
    const result = await pollTransfer(
      queued,
      async () =>
        unwrap(
          await client.GET("/api/candidates/upload-sessions/{id}", {
            params: { path: { id: sessionId } },
          }),
        ),
      ["finalizing"],
    );
    applyCompletedSession(result);
  }

  async function resumeSession() {
    if (!recoverableSessionId) return;
    await action.run(async () => {
      setProgress("正在恢复上次上传会话…");
      const session = await unwrap(
        await client.GET("/api/candidates/upload-sessions/{id}", {
          params: { path: { id: recoverableSessionId } },
        }),
      );
      if (session.status === "expired") {
        storeCandidateUploadSessionId(null);
        setRecoverableSessionId(null);
        setProgress("");
        throw new Error("上次上传会话已过期，请重新选择文件");
      }
      if (session.status === "finalizing") {
        await finishSession(session.id);
        return;
      }
      if (session.status === "completed") {
        applyCompletedSession(session);
        return;
      }
      setProgress("正在校验已上传文件并建立候选组…");
      await finishSession(session.id);
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!authorId || !files.length) return;
    await action.run(async () => {
      setProgress("正在计算文件校验值…");
      const descriptors = await Promise.all(
        files.map(async (file) => ({
          sourceName: file.name,
          contentType: contentType(file),
          size: file.size,
          checksum: await checksum(file),
        })),
      );
      setProgress("正在创建安全上传会话…");
      const session = await unwrap(
        await client.POST("/api/candidates/upload-sessions", {
          body: {
            authorId,
            ...(text.trim() ? { text: text.trim() } : {}),
            ...(sourceUrl.trim() ? { sourceUrl: sourceUrl.trim() } : {}),
            files: descriptors,
          },
        }),
      );
      storeCandidateUploadSessionId(session.id);
      setRecoverableSessionId(session.id);
      const problems: Record<string, string> = {};
      for (const [index, file] of files.entries()) {
        const item = session.items[index];
        if (!item?.upload) continue;
        setProgress(`正在上传 ${index + 1}/${files.length}：${file.name}`);
        try {
          const response = await authenticatedFetch(item.upload.url, {
            method: item.upload.method,
            headers: item.upload.headers,
            body: file,
          });
          if (!response.ok) {
            problems[item.id] =
              response.status === 401 || response.status === 403
                ? "上传签名已失效，请重新选择文件"
                : `文件上传失败（HTTP ${response.status}），请重试`;
            continue;
          }
        } catch {
          problems[item.id] = "文件上传网络失败，请检查连接后重试";
        }
      }
      setUploadProblems(problems);
      setProgress("正在校验并建立候选组…");
      await finishSession(session.id);
    });
  }

  function updateDraft(
    candidateId: string,
    change: Partial<(typeof drafts)[string]>,
  ) {
    setDrafts((current) => ({
      ...current,
      [candidateId]: { ...current[candidateId], ...change },
    }));
  }

  function movePreview(candidateId: string, index: number, offset: -1 | 1) {
    const draft = drafts[candidateId];
    if (!draft) return;
    const media = [...draft.media];
    const target = index + offset;
    if (target < 0 || target >= media.length) return;
    [media[index], media[target]] = [media[target], media[index]];
    updateDraft(candidateId, { media });
  }

  async function confirmUpload() {
    if (!completed) return;
    const candidates = completed.items.flatMap((item) =>
      item.candidate ? [item.candidate] : [],
    );
    await action.run(async () => {
      if (destination === "direct") onImportNotice(null);
      try {
        await checkpoints.current.confirm(candidates, drafts, destination);
      } catch (error) {
        if (destination === "direct")
          onImportNotice({
            tone: "warning",
            message: "直接入库未全部确认，请查看详情",
          });
        throw error;
      }
      if (destination === "direct")
        onImportNotice({
          tone: "success",
          message: `${candidates.length} 个图组入库完成`,
        });
      void onUploaded().catch(() => {});
      onClose();
    });
  }
  return (
    <dialog
      ref={dialogRef}
      className="workspace-business-dialog workspace-upload-dialog"
      onCancel={onClose}
    >
      <header>
        <div>
          <span>图源导入</span>
          <h2>手动上传图源</h2>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}>
          关闭
        </Button>
      </header>
      {completed ? (
        <section className="workspace-upload-preview">
          <p>
            检查每个图组的作者、原帖配文和页序；裸图各自成组，ZIP
            内图片保持为同一组。
          </p>
          {completed.items.map((item) => {
            const candidate = item.candidate;
            const draft = candidate ? drafts[candidate.id] : null;
            if (!candidate || !draft) {
              return item.status === "failed" ? (
                <p className="account-error" key={item.id}>
                  {item.sourceName}：{uploadProblems[item.id] ?? item.message}
                </p>
              ) : null;
            }
            return (
              <Surface key={candidate.id} variant="soft">
                <div className="workspace-upload-preview-heading">
                  <strong>{item.sourceName}</strong>
                  <Badge>{draft.media.length} 页</Badge>
                </div>
                <div className="workspace-upload-preview-fields">
                  <AuthorPicker
                    value={draft.authorId}
                    disabled={
                      action.busy ||
                      checkpoints.current.isImported(candidate.id)
                    }
                    onValueChange={(value) =>
                      updateDraft(candidate.id, { authorId: value })
                    }
                  />
                  <TextField
                    label="原帖配文（可选）"
                    disabled={
                      action.busy ||
                      checkpoints.current.isImported(candidate.id)
                    }
                    value={draft.text}
                    maxLength={4000}
                    onChange={(event) =>
                      updateDraft(candidate.id, { text: event.target.value })
                    }
                  />
                  <TextField
                    label="来源链接（可选）"
                    type="url"
                    disabled={
                      action.busy ||
                      checkpoints.current.isImported(candidate.id)
                    }
                    value={draft.sourceUrl}
                    onChange={(event) =>
                      updateDraft(candidate.id, {
                        sourceUrl: event.target.value,
                      })
                    }
                  />
                </div>
                <div className="workspace-upload-page-order">
                  {draft.media.map((media, index) => (
                    <div key={media.id}>
                      <CandidateMediaThumbnail
                        candidateId={candidate.id}
                        media={media}
                      />
                      <span>{index + 1}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={
                          action.busy ||
                          checkpoints.current.isImported(candidate.id) ||
                          index === 0
                        }
                        onClick={() => movePreview(candidate.id, index, -1)}
                      >
                        前移
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={
                          action.busy ||
                          checkpoints.current.isImported(candidate.id) ||
                          index === draft.media.length - 1
                        }
                        onClick={() => movePreview(candidate.id, index, 1)}
                      >
                        后移
                      </Button>
                    </div>
                  ))}
                </div>
              </Surface>
            );
          })}
          <SelectField
            label="完成后"
            disabled={action.busy}
            value={destination}
            onValueChange={(value) =>
              setDestination(value as "direct" | "candidate")
            }
          >
            <option value="direct">直接入库（默认）</option>
            <option value="candidate">进入候选池</option>
          </SelectField>
          <Feedback error={action.error} success={action.success} />
          <div className="workspace-dialog-actions">
            <Button
              loading={action.busy}
              disabled={
                !checkpoints.current.canConfirm(
                  completed.items.flatMap((item) =>
                    item.candidate ? [item.candidate] : [],
                  ),
                  drafts,
                )
              }
              onClick={() => void confirmUpload()}
            >
              确认{destination === "direct" ? "并直接入库" : "进入候选池"}
            </Button>
          </div>
        </section>
      ) : (
        <form
          className="workspace-stacked-form"
          onSubmit={(event) => void submit(event)}
        >
          <p>
            每张裸图单独形成图组；每个 ZIP 形成一个多页图组。ZIP
            最多读取两层目录，统一的末尾 -1/-01 编号会自动排序。
          </p>
          <AuthorPicker
            value={authorId}
            onValueChange={setAuthorId}
            disabled={action.busy}
          />
          <TextField
            label="原帖配文（可选）"
            value={text}
            maxLength={4000}
            onChange={(event) => setText(event.target.value)}
          />
          <TextField
            label="来源链接（可选）"
            type="url"
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
          />
          <ImagePicker
            label="图片或 ZIP"
            formats="source"
            files={files}
            onChange={setFiles}
            multiple
            maxFiles={20}
            maxFileSize={25 * 1024 * 1024}
            disabled={action.busy}
          />
          <Feedback error={action.error} success={action.success} />
          {progress && <p className="workspace-muted">{progress}</p>}
          {recoverableSessionId && !progress && (
            <div className="workspace-inline-actions">
              <span className="workspace-muted">
                发现上次未收口的上传会话。
              </span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={action.busy}
                onClick={() => void resumeSession()}
              >
                恢复处理
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={action.busy}
                onClick={() => {
                  storeCandidateUploadSessionId(null);
                  setRecoverableSessionId(null);
                }}
              >
                放弃记录
              </Button>
            </div>
          )}

          <Button
            type="submit"
            loading={action.busy}
            disabled={!authorId || !files.length}
            leadingIcon={<Upload size={16} />}
          >
            上传并预览图组
          </Button>
        </form>
      )}
    </dialog>
  );
}
