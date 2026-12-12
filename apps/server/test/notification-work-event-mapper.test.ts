import assert from "node:assert/strict";
import test from "node:test";
import { mapWorkEventNotification } from "../src/notifications/notification-work-event-mapper.js";
import {
  notificationPreview,
  materialChangeMessage,
  normalizeNotificationEvent,
} from "../src/notifications/notification-events.js";

const source = {
  id: "00000000-0000-4000-8000-000000000001",
  workId: "00000000-0000-4000-8000-000000000002",
  workNumber: 42,
  action: "stage_joined",
  createdAt: new Date("2026-11-07T00:00:00Z"),
  fromWorkflowStatus: null,
  toWorkflowStatus: null,
  fromReviewStatus: null,
  toReviewStatus: null,
  detail: {
    stage: "translate",
    reason: "SECRET_CANARY",
    url: "https://private.example",
  },
};

test("work mapper freezes only historical allowlisted facts and capture order", () => {
  const mapped = mapWorkEventNotification(source, 7)!;
  assert.equal(mapped.eventKey, `work-event:${source.id}`);
  assert.equal(mapped.aggregateVersion, 0);
  assert.equal(mapped.ordinal, 7);
  assert.deepEqual(normalizeNotificationEvent(mapped).snapshot, {
    workNumber: 42,
    title: null,
    authorName: null,
    actorName: null,
    stage: "translate",
  });
  assert.doesNotMatch(JSON.stringify(mapped), /SECRET_CANARY|private.example/);
});

test("start events distinguish participation and use fixed handoff/publish stages", () => {
  assert.equal(
    mapWorkEventNotification({ ...source, action: "stage_started" }, 1)?.type,
    "stage_started",
  );
  assert.equal(
    mapWorkEventNotification(
      { ...source, action: "typeset_handoff_started" },
      1,
    )?.stage,
    "typeset",
  );
  assert.equal(
    mapWorkEventNotification({ ...source, action: "publish_confirmed" }, 1)
      ?.stage,
    "publish",
  );
  assert.doesNotMatch(
    notificationPreview("stage_joined", false),
    /待翻译 → 翻译中/,
  );
  assert.match(notificationPreview("stage_started", false), /待翻译 → 翻译中/);
});

test("unsupported actions and invalid allowlisted facts are deterministic poison", () => {
  assert.equal(
    mapWorkEventNotification(
      { ...source, action: "review_revision_joined" },
      1,
    ),
    null,
  );
  assert.throws(
    () =>
      mapWorkEventNotification({ ...source, detail: { stage: "secret" } }, 1),
    /notification_event_invalid/,
  );
  assert.throws(
    () => mapWorkEventNotification({ ...source, createdAt: new Date(NaN) }, 1),
    /notification_event_invalid/,
  );
});

test("participation kind projects only the exact durable claim/join shapes for the same stage", () => {
  const userId = "00000000-0000-4000-8000-000000000009";
  for (const [operation, kind] of [
    [`claim:translate:${userId}:`, "claim"],
    [`claim:translate:${userId}:署名:含冒号`, "claim"],
    ["join:translate:", "join"],
    ["join:translate:署名:含冒号", "join"],
  ]) {
    const mapped = mapWorkEventNotification(
      { ...source, detail: { ...source.detail, operation } },
      1,
    )!;
    assert.equal(
      normalizeNotificationEvent(mapped).snapshot.participationKind,
      kind,
    );
    assert.doesNotMatch(
      JSON.stringify(mapped),
      /operation|署名|SECRET_CANARY|private.example/,
    );
    assert.doesNotMatch(JSON.stringify(mapped), new RegExp(userId));
  }
  for (const operation of [
    undefined,
    "claim",
    "join",
    "join:translate",
    "claim:translate:",
    "claim:translate:not-a-uuid:",
    `claim:typeset:${userId}:`,
    "join:typeset:",
    `assign:translate:${userId}:`,
    { claim: true },
  ]) {
    const mapped = mapWorkEventNotification(
      { ...source, detail: { stage: "translate", operation } },
      1,
    )!;
    assert.equal("participationKind" in mapped, false);
  }
  const unrelated = mapWorkEventNotification(
    {
      ...source,
      action: "stage_started",
      detail: { stage: "translate", operation: "join:translate:" },
    },
    1,
  )!;
  assert.equal("participationKind" in unrelated, false);
});

test("only formal material revisions and direct proofreading additions carry safe audience facts", () => {
  const map = (action: string, detail: Record<string, unknown>) =>
    mapWorkEventNotification({ ...source, action, detail }, 1);
  assert.equal(
    map("typeset_version_uploaded", { operation: "typeset-page-save" }),
    null,
  );
  const revised = normalizeNotificationEvent(
    map("typeset_version_uploaded", {
      operation: "typeset-page-save",
      isRevision: true,
      affectedPageNumbers: [3, 1, 1],
      affectsSupplement: true,
    })!,
  );
  assert.deepEqual(revised.snapshot.affectedPageNumbers, [1, 3]);
  assert.equal(revised.snapshot.affectsSupplement, true);
  assert.equal(
    map("metadata_updated", { operation: "source-hd-replaced", pageNumber: 2 })
      ?.materialChange,
    "source",
  );
  const assignment = map("stage_joined", {
    stage: "proofread",
    operation: "assign:proofread:user",
    addedProofreader: "协作成员",
  });
  assert.equal(assignment?.addedProofreader, "协作成员");
  assert.equal(
    map("metadata_updated", { addedProofreader: "unrelated" })
      ?.addedProofreader,
    undefined,
  );
});

test("page-stage personal submissions notify only when the whole work advances", () => {
  for (const [stage, current, next] of [
    ["translate", "translating", "pending_proofread"],
    ["typeset", "typesetting", "pending_publish"],
  ]) {
    const submit = {
      ...source,
      action: "stage_submitted",
      fromWorkflowStatus: current,
      toWorkflowStatus: current,
      detail: {
        stage,
        operation: `submit:${stage}`,
        participantIds: ["private"],
      },
    };
    assert.equal(
      mapWorkEventNotification(submit, 1),
      null,
      `${stage} first member`,
    );
    const final = mapWorkEventNotification(
      { ...submit, toWorkflowStatus: next },
      2,
    )!;
    assert.equal(final.type, "stage_submitted");
    assert.equal(final.stage, stage);
    assert.equal(final.ordinal, 2);
    assert.equal(final.toWorkflowStatus, next);
    // Old events without workflow facts remain readable; never infer personal
    // completion from missing historical metadata or require new version keys.
    const legacy = mapWorkEventNotification(
      {
        ...submit,
        fromWorkflowStatus: null,
        toWorkflowStatus: null,
        detail: { stage },
      },
      3,
    )!;
    assert.equal(legacy.type, "stage_submitted");
    assert.equal(legacy.stage, stage);
  }
});

test("long revisions preserve the full page snapshot and keep fragmented notifications short", () => {
  const revision = (pages: number[]) =>
    normalizeNotificationEvent(
      mapWorkEventNotification(
        {
          ...source,
          action: "typeset_version_uploaded",
          detail: {
            operation: "typeset-page-save",
            isRevision: true,
            affectedPageNumbers: pages,
            affectsSupplement: true,
          },
        },
        1,
      )!,
    );
  const all = Array.from({ length: 1000 }, (_, i) => i + 1);
  for (const length of [101, 1000]) {
    const pages = all.slice(0, length);
    const event = revision(pages);
    assert.deepEqual(event.snapshot.affectedPageNumbers, pages);
    assert.match(
      materialChangeMessage(event.snapshot),
      new RegExp(`第1–${length}页及补充图`),
    );
  }
  const sparse = all.filter((n) => n % 2 !== 0);
  const event = revision(sparse);
  assert.deepEqual(event.snapshot.affectedPageNumbers, sparse);
  assert.match(materialChangeMessage(event.snapshot), /共 500 页及补充图/);
  assert.throws(() => revision([...all, 1001]));
});
