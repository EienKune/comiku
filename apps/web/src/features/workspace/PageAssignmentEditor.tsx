import { invalidateWorkViews } from "./work-cache";
import { useConfirmation } from "../../components/use-confirmation";
import { PageWorkflowDialog } from "./PageWorkflowOverview";
import {
  workPageAssignments,
  translationReleaseHeads,
  pageNumbers,
  releaseSupplements,
} from "./page-workflow";
import { useEffect, useMemo, useState } from "react";
import { Button, SelectControl } from "../../components/ui";
import { useAccount } from "../account/account-context";
import { client, queryClient, unwrap } from "../account/api";
import { Feedback } from "../account/forms";
import { useAction } from "../account/use-action";
import {
  canHandleStage,
  stageClaimAccess,
  type ClaimStage,
} from "./work-views";
import { type WorkDetail, type CoordinatedStage } from "./workspace-data";

export function PageAssignmentEditor({
  work,
  participant: initialParticipant,
  manageParticipants,
  onUpdated,
  onLeave,
  leaveBusy = false,
  leaveError = "",
}: {
  work: WorkDetail;
  participant: WorkDetail["participants"][number];
  manageParticipants?: WorkDetail["participants"];
  onUpdated: (work: WorkDetail) => void;
  onLeave?: () => Promise<void>;
  leaveBusy?: boolean;
  leaveError?: string;
}) {
  const user = useAccount();
  const action = useAction();
  const [participantId, setParticipantId] = useState(initialParticipant.id);
  const participant =
    manageParticipants?.find((person) => person.id === participantId) ??
    initialParticipant;
  const assignments = useMemo(
    () =>
      workPageAssignments(work).filter(
        (page) => page.stage === participant.stage,
      ),
    [work, participant.stage],
  );
  const owned = useMemo(
    () =>
      assignments
        .filter((page) => page.participantId === participant.id)
        .map((page) => page.workImageId),
    [assignments, participant.id],
  );
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(owned);
  useEffect(() => setSelected(owned), [owned]);
  const confirmation = useConfirmation([
    work.id,
    work.revision,
    participant.id,
    selected,
  ]);
  const own = participant.userId === user.id;
  async function save() {
    await action.run(async () => {
      const released = owned.filter((id) => !selected.includes(id));
      let supplements: Awaited<ReturnType<typeof releaseSupplements>> = [];
      if (participant.stage === "typeset" && selected.length === 0)
        supplements = await releaseSupplements(work.id, participant.id);
      if (
        released.length &&
        !(await confirmation.confirm({
          title: "取消这些页的认领？",
          description: `第 ${pageNumbers(work, released)} 页：取消认领将清空这些页的当前${participant.stage === "typeset" ? "成图" : "翻译内容"}和提交。${supplements.length ? `同时清空补充图：${supplements.map((draft) => draft.sourceName).join("、")}。` : ""}历史版本保留。`,
          confirmLabel: "清空并取消认领",
          danger: true,
        }))
      )
        return;
      const body = {
        expectedRevision: work.revision,
        idempotencyKey: crypto.randomUUID(),
        stage: participant.stage as CoordinatedStage,
        participantId: participant.id,
        imageIds: selected,
        confirmClearDraft: released.length > 0,
        impactImageIds: released,
        ...(participant.stage === "translate" && {
          impactTranslationHeads: translationReleaseHeads(work, released),
        }),
        impactSupplementIds: supplements.map((draft) => draft.id),
      };
      const updated = await unwrap(
        await client.POST("/api/works/{id}/stages/assignments", {
          params: { path: { id: work.id } },
          body,
        }),
      );
      onUpdated(updated);
      queryClient.removeQueries({
        queryKey: ["translation-editor", work.id],
        exact: true,
      });
      await invalidateWorkViews(work.id);
      action.setSuccess("页码认领已更新");
      setOpen(false);
    });
  }
  const editable =
    !participant.submittedAt &&
    stageClaimAccess(user, work, participant.stage as ClaimStage).inWindow &&
    (!own ||
      canHandleStage(
        user,
        participant.stage as ClaimStage,
        work.sourceLanguage,
      ));
  const submitted = new Set(
    assignments
      .filter((page) => page.submittedAt)
      .map((page) => page.workImageId),
  );
  const allowed = new Set(
    (own && !manageParticipants
      ? work.images
          .filter(
            (image) =>
              !assignments.some(
                (page) =>
                  page.workImageId === image.id &&
                  page.participantId &&
                  page.participantId !== participant.id,
              ),
          )
          .map((image) => image.id)
      : owned
    ).filter((id) => !submitted.has(id)),
  );
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        className="workspace-page-assignment-manage"
        disabled={leaveBusy}
        onClick={() => {
          setSelected(owned);
          action.clearError();
          setOpen(true);
        }}
      >
        {manageParticipants
          ? "管理页认领"
          : `管理本人认领 · ${owned.length} 页`}
      </Button>
      {open && (
        <PageWorkflowDialog
          work={work}
          stage={participant.stage as "translate" | "typeset"}
          title={manageParticipants ? "管理页认领" : "管理本人认领"}
          toolbar={
            manageParticipants && (
              <label className="workspace-claim-member-select">
                管理成员
                <SelectControl
                  aria-label="管理成员"
                  value={participant.id}
                  disabled={action.busy || leaveBusy}
                  onValueChange={(value) => {
                    setParticipantId(value);
                    action.clearError();
                  }}
                >
                  {manageParticipants.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.displayName}
                    </option>
                  ))}
                </SelectControl>
              </label>
            )
          }
          busy={action.busy || leaveBusy}
          onClose={() => setOpen(false)}
          selection={
            !editable
              ? undefined
              : {
                  ids: selected,
                  available: allowed,
                  toggle: (id) =>
                    setSelected((current) =>
                      current.includes(id)
                        ? current.filter((x) => x !== id)
                        : [...current, id],
                    ),
                }
          }
          footer={
            !editable ? undefined : (
              <>
                <Feedback
                  error={action.error || leaveError}
                  success={action.success}
                />
                {own && onLeave && (
                  <Button
                    size="sm"
                    variant="danger"
                    className="workspace-page-assignment-leave"
                    loading={leaveBusy}
                    disabled={action.busy}
                    onClick={() => void onLeave()}
                  >
                    取消接取
                  </Button>
                )}
                {editable && (
                  <Button
                    size="sm"
                    loading={action.busy}
                    disabled={leaveBusy}
                    onClick={() => void save()}
                  >
                    保存认领
                  </Button>
                )}
              </>
            )
          }
        />
      )}
      {confirmation.dialog}
    </>
  );
}
