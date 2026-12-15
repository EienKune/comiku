import type { components } from "@comiku/api-client";
import type { PageEditor } from "./page-access";
import { pageRanges } from "../../lib/page-ranges";

export function pendingTranslations(
  editor: PageEditor | undefined,
  userId: string,
) {
  return (
    editor?.pageAssignments?.filter(
      (p) => p.userId === userId && !p.submittedAt,
    ) ?? []
  );
}

export function firstEditorPage(
  editor: PageEditor,
  userId: string,
  search: string,
) {
  const params = new URLSearchParams(search);
  const requestedId = params.get("imageId");
  if (requestedId) {
    const index = editor.images.findIndex((image) => image.id === requestedId);
    if (index >= 0) return index;
  }
  const requested = Number(params.get("page"));
  if (
    Number.isInteger(requested) &&
    requested >= 1 &&
    requested <= editor.images.length
  )
    return requested - 1;
  if (editor.submissionStage !== "translate") return 0;
  const mine = new Set(
    pendingTranslations(editor, userId).map((p) => p.workImageId),
  );
  return Math.max(
    0,
    editor.images.findIndex((image) => mine.has(image.id)),
  );
}

function inTranslationStage(editor: PageEditor) {
  return (
    editor.workflowStatus === "pending_translate" ||
    editor.workflowStatus === "translating"
  );
}

export function assignmentLabels(
  editor: PageEditor | undefined,
  userId: string,
) {
  const labels = new Map<string, string>();
  if (editor?.collaborationMode !== "multi" || !inTranslationStage(editor))
    return labels;
  for (const page of editor.pageAssignments ?? []) {
    const mine = page.userId === userId;
    labels.set(
      page.workImageId,
      !page.userId
        ? "未认领"
        : page.submittedAt
          ? mine
            ? "我已交"
            : "他人已交"
          : mine
            ? "我待交"
            : "他人负责",
    );
  }
  return labels;
}

export function pageReadOnlyReason(
  editor: PageEditor,
  userId: string,
  imageId?: string,
) {
  if (
    !inTranslationStage(editor) ||
    editor.collaborationMode !== "multi" ||
    !imageId
  )
    return;
  const page = editor.pageAssignments?.find((p) => p.workImageId === imageId);
  if (!page) return;
  if (!page.userId) return "此页尚未认领，可在作品详情选择分工。";
  if (page.userId !== userId) return "此页由其他成员负责，仅可查看。";
  if (page.submittedAt) return "此页已提交，取消本人提交后可修改。";
}

export function pageReviewNotes(
  images: readonly {
    id: string;
    orderIndex: number;
    entries: readonly unknown[];
  }[],
  seen: ReadonlySet<string>,
) {
  const unseen: number[] = [],
    empty: number[] = [];
  for (const page of images) {
    if (!seen.has(page.id)) unseen.push(page.orderIndex + 1);
    if (!page.entries.length) empty.push(page.orderIndex + 1);
  }
  const notes: string[] = [];
  if (unseen.length) notes.push(`本次未查看 · 第 ${pageRanges(unseen)} 页`);
  if (empty.length) notes.push(`没有标记 · 第 ${pageRanges(empty)} 页`);
  return notes;
}

export function submissionResult(
  work: components["schemas"]["WorkDetailDto"],
  stage: "translate" | "proofread",
) {
  if (stage === "proofread") return "校对已提交，作品进入待嵌字。";
  if (work.workflowStatus === "pending_proofread")
    return "翻译已交齐，作品已进入待校对。";
  const submitted = new Set(
    work.pageAssignments
      ?.filter((p) => p.stage === "translate" && p.submittedAt)
      .map((p) => p.workImageId),
  );
  const missing = work.images?.filter(
    (image) => !submitted.has(image.id),
  ).length;
  return missing && work.workflowStatus === "translating"
    ? `本人翻译已提交，全作还差 ${missing} 页。`
    : "本人翻译已提交。";
}
