import { ConflictException } from "@nestjs/common";
import { Prisma, type WorkStage } from "../generated/prisma/client.js";

/** Call with the work row locked. New imports and unambiguous old single owners materialize lazily. */
export async function ensurePageAssignments(
  tx: Prisma.TransactionClient,
  workId: string,
  stage: WorkStage,
) {
  if (stage !== "translate" && stage !== "typeset") return;
  const images = await tx.workImage.findMany({
    where: { workId },
    orderBy: { orderIndex: "asc" },
    select: { id: true },
  });
  await tx.workPageAssignment.createMany({
    data: images.map(({ id }) => ({ workId, workImageId: id, stage })),
    skipDuplicates: true,
  });
  const work = await tx.work.findUniqueOrThrow({ where: { id: workId } });
  if (work.collaborationMigrationIssue)
    throw new ConflictException({
      code: "COLLABORATION_MIGRATION_REQUIRED",
      message: work.collaborationMigrationIssue,
    });
  if (work.collaborationMode !== "single") return;
  const owners = await tx.workStageParticipant.findMany({
    where: { workId, stage, leftAt: null },
    orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
  });
  if (owners.length > 1)
    throw new ConflictException("当前职责归属有冲突，需要先核对存量数据");
  if (owners.length === 1) {
    await tx.workPageAssignment.updateMany({
      where: { workId, stage, participantId: null },
      data: { participantId: owners[0].id, generation: { increment: 1 } },
    });
    await tx.workStageAssignment.createMany({
      data: images.map(({ id }) => ({
        participantId: owners[0].id,
        workImageId: id,
        assignedById: owners[0].userId,
      })),
      skipDuplicates: true,
    });
  }
}

export function pageSubmissionCurrent(page: {
  participantId: string | null;
  generation: number;
  draftRevision: number;
  submittedAt: Date | null;
  submittedGeneration: number | null;
  submittedRevision: number | null;
}) {
  return Boolean(
    page.participantId &&
    page.submittedAt &&
    page.submittedGeneration === page.generation &&
    page.submittedRevision === page.draftRevision,
  );
}

type DraftPage = {
  workImageId: string;
  generation: number;
  draftRevision: number;
};
type DraftHead = { imageId: string; generation: number; draftRevision: number };

/** A confirmation covers exactly these pages, including both ownership and content. */
export function changedDraftPages(pages: DraftPage[], heads: DraftHead[] = []) {
  const byId = new Map(heads.map((head) => [head.imageId, head]));
  if (byId.size !== heads.length || heads.length !== pages.length)
    return pages.map((p) => p.workImageId);
  return pages
    .filter((page) => {
      const head = byId.get(page.workImageId);
      return (
        !head ||
        head.generation !== page.generation ||
        head.draftRevision !== page.draftRevision
      );
    })
    .map((page) => page.workImageId);
}

/** Proofreading is shared. Text edits increment entry revisions without changing the work revision. */
export async function proofreadDraftStamp(
  tx: Prisma.TransactionClient,
  workId: string,
) {
  const [row] = await tx.$queryRaw<{ stamp: string }[]>`
    SELECT md5(coalesce(string_agg(concat_ws(':', i.id, i.translation_revision, e.id, e.revision), ',' ORDER BY i.id, e.id), '')) AS stamp
    FROM work_images i LEFT JOIN translation_entries e ON e.work_image_id = i.id
    WHERE i.work_id = ${workId}::uuid`;
  return row.stamp;
}

/** Restore the last effective submission when an unfinished page or supplement is removed. */
export async function restoreRemainingSubmission(
  tx: Prisma.TransactionClient,
  workId: string,
  participantId: string,
  stage: WorkStage,
) {
  const pages = await tx.workPageAssignment.findMany({
    where: { workId, stage, participantId },
  });
  if (!pages.length) {
    await tx.workStageParticipant.update({
      where: { id: participantId },
      data: { leftAt: new Date() },
    });
    return;
  }
  let complete = pages.every(pageSubmissionCurrent);
  if (complete && stage === "typeset") {
    const drafts = await tx.workTypesetDraft.findMany({
      where: { workId, participantId },
      select: {
        workImageId: true,
        assignmentGeneration: true,
        revision: true,
        submittedRevision: true,
        fileObject: { select: { lifecycleStatus: true, deletedAt: true } },
      },
    });
    const owners = new Map(pages.map((p) => [p.workImageId, p.generation]));
    complete =
      drafts.filter((d) => d.workImageId).length === pages.length &&
      drafts.every(
        (d) =>
          d.submittedRevision === d.revision &&
          d.fileObject.lifecycleStatus === "active" &&
          !d.fileObject.deletedAt &&
          (!d.workImageId ||
            owners.get(d.workImageId) === d.assignmentGeneration),
      );
  }
  const submittedAt = complete
    ? new Date(Math.max(...pages.map((page) => page.submittedAt!.getTime())))
    : null;
  await tx.workStageParticipant.update({
    where: { id: participantId },
    data: { submittedAt },
  });
}
