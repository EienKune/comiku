import { useConfirmation } from "../../components/use-confirmation";
import { workflowLabels } from "./work-status";
import { downloadPrepared } from "./transfers-api";
import { useState, type FormEvent } from "react";
import type { components } from "@comiku/api-client";
import { Download, ExternalLink, FileText } from "lucide-react";
import { Badge, Button, Surface, TextField } from "../../components/ui";
import { OptionalSection } from "../../components/OptionalSection";
import { useAccount } from "../account/account-context";
import { client, queryClient, unwrap } from "../account/api";
import { Feedback } from "../account/forms";
import { useAction } from "../account/use-action";
import { type WorkDetail, dateTime, useApiQuery } from "./workspace-data";
import { ReviewStageNotice } from "./ReviewStageNotice";

type PublishingView = components["schemas"]["PublishingViewDto"];

export function PublishingPanel({
  work,
  canConfirm,
  onUpdated,
}: {
  work: WorkDetail;
  canConfirm: boolean;
  onUpdated: (view: PublishingView) => Promise<unknown>;
}) {
  const user = useAccount();
  const action = useAction();
  const [note, setNote] = useState("");
  const query = useApiQuery(["publishing", work.id, work.revision], async () =>
    unwrap(
      await client.GET("/api/works/{workId}/publishing", {
        params: { path: { workId: work.id } },
      }),
    ),
  );

  const confirmation = useConfirmation([
    work.id,
    work.revision,
    query.data?.workRevision,
    canConfirm,
    user,
    action.busy,
    note,
  ]);

  async function copyText(text: string) {
    await action.run(async () => {
      if (!navigator.clipboard?.writeText) {
        throw new Error("当前浏览器不支持剪贴板写入，请手动选择文案复制");
      }
      await navigator.clipboard.writeText(text);
      action.setSuccess("发布文案已复制");
    });
  }

  async function downloadImages() {
    await action.run(async () => {
      await downloadPrepared({
        purpose: "publication",
        workId: work.id,
        expectedRevision: work.revision,
        expectedEditorEpoch: work.editorEpoch,
        idempotencyKey: crypto.randomUUID(),
      });
      action.setSuccess("当前成图包已下载");
    });
  }

  async function confirmPublication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.data) return;
    if (
      !(await confirmation.confirm({
        title: "确认发布完成？",
        description: `请确认已使用成图版本 v${query.data.currentTypesetVersionNumber} 完成发布。文案和版本将保存为不可变历史。`,
        confirmLabel: "确认发布",
      }))
    ) {
      return;
    }
    await action.run(async () => {
      const result = await unwrap(
        await client.POST("/api/works/{workId}/publishing/confirm", {
          params: { path: { workId: work.id } },
          body: {
            expectedRevision: query.data!.workRevision,
            idempotencyKey: crypto.randomUUID(),
            note: note.trim() || null,
          },
        }),
      );
      queryClient.setQueryData(
        ["publishing", work.id, result.workRevision],
        result,
      );
      setNote("");
      await onUpdated(result);
      action.setSuccess("发布已确认并保存历史快照");
    });
  }

  async function savePublicationBody(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.data) return;
    const body = String(
      new FormData(event.currentTarget).get("publicationBody") ?? "",
    ).trim();
    await action.run(async () => {
      const updated = await unwrap(
        await client.PATCH("/api/works/{id}", {
          params: { path: { id: work.id } },
          body: {
            publicationBody: body || null,
            expectedRevision: query.data!.workRevision,
            idempotencyKey: crypto.randomUUID(),
          },
        }),
      );
      queryClient.setQueryData(["work", work.id], updated);
      await onUpdated(query.data!);
      action.setSuccess(body ? "作品正文已保存" : "作品正文已清空");
    });
  }

  return (
    <Surface id="publishing" className="workspace-panel workspace-publishing">
      {confirmation.dialog}
      <div className="workspace-panel-heading">
        <div>
          <h2>发布整理</h2>
          <p>文案由服务端模板生成；原帖链接单独提供，不写入默认文案。</p>
        </div>
        {query.data && (
          <Badge
            tone={
              query.data.workflowStatus === "published" ? "success" : "warning"
            }
          >
            {workflowLabels[query.data.workflowStatus]}
          </Badge>
        )}
      </div>
      <ReviewStageNotice
        work={work}
        message="发布文案和成图仍可查看、复制及下载；审核解决前不能确认发布。"
      />
      {query.isPending ? (
        <p className="workspace-muted">正在整理发布内容…</p>
      ) : query.isError ? (
        <p className="account-error">{query.error.message}</p>
      ) : query.data ? (
        <>
          <div className="workspace-publish-summary">
            <span>当前成图 v{query.data.currentTypesetVersionNumber}</span>
            <span>{query.data.imageCount} 页</span>
            <span>{query.data.templateName}</span>
            {query.data.sourcePostUrl && (
              <a
                href={query.data.sourcePostUrl}
                target="_blank"
                rel="noreferrer"
              >
                打开原帖 <ExternalLink size={14} />
              </a>
            )}
          </div>
          <pre className="workspace-publish-copy">
            {query.data.generatedText}
          </pre>
          {work.reviewStatus === "normal" &&
            work.workflowStatus === "pending_publish" &&
            user.permissions.includes("works:metadata") && (
              <OptionalSection
                label="作品正文（可选）"
                hasContent={Boolean(query.data.body)}
              >
                <form
                  className="workspace-stacked-form"
                  key={query.data.body ?? ""}
                  onSubmit={(event) => void savePublicationBody(event)}
                >
                  <label className="ui-field">
                    <span className="ui-field__label">作品正文</span>
                    <div className="ui-field__control">
                      <textarea
                        name="publicationBody"
                        defaultValue={query.data.body ?? ""}
                        maxLength={10000}
                        placeholder="选填；原帖配文不会自动加入发布文案"
                      />
                    </div>
                  </label>
                  <Button type="submit" size="sm" loading={action.busy}>
                    保存作品正文
                  </Button>
                </form>
              </OptionalSection>
            )}
          <div className="workspace-inline-actions">
            <Button
              variant="secondary"
              loading={action.busy}
              onClick={() => void copyText(query.data!.generatedText)}
            >
              <FileText size={16} />
              复制文案
            </Button>
            <Button
              variant="secondary"
              loading={action.busy}
              onClick={() => void downloadImages()}
            >
              <Download size={16} />
              下载当前成图
            </Button>
          </div>
          {canConfirm &&
            query.data.workflowStatus === "pending_publish" &&
            work.reviewStatus === "normal" && (
              <form
                className="workspace-publish-confirm"
                onSubmit={(event) => void confirmPublication(event)}
              >
                <TextField
                  label="发布备注（可选）"
                  value={note}
                  maxLength={1000}
                  onChange={(event) => setNote(event.target.value)}
                />
                <Button type="submit" loading={action.busy}>
                  确认已经发布
                </Button>
              </form>
            )}
          <Feedback error={action.error} success={action.success} />
          {query.data.records.length > 0 && (
            <div className="workspace-publish-history">
              <h3>发布历史</h3>
              {query.data.records.map((record) => (
                <details key={record.id}>
                  <summary>
                    v{record.typesetVersionNumber} · {record.publishedByName} ·{" "}
                    {dateTime(record.publishedAt)}
                  </summary>
                  {record.note && <p>{record.note}</p>}
                  <pre>{record.generatedText}</pre>
                </details>
              ))}
            </div>
          )}
        </>
      ) : null}
    </Surface>
  );
}
