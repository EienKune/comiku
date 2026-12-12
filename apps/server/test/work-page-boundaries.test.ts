import { mapStorageBatches } from "../src/files/map-storage-batches.js";
import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CreateDirectUploadDto } from "../src/transfers/transfers.dto.js";
import { CreateTypesetUploadSessionDto } from "../src/typesetting/typeset-upload.dto.js";
import { ApplyTypesetImportDto } from "../src/typesetting/typeset-collaboration.dto.js";
import test from "node:test";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import {
  JoinWorkStageDto,
  SubmitWorkStageDto,
  LeaveWorkStageDto,
  UpdateStageAssignmentsDto,
  UpdateWorkCollaborationDto,
  CompleteStageContributionDto,
} from "../src/works/works.dto.js";

test("a single work accepts 1,000 pages through claim, reassignment, delivery and release", () => {
  const mutation = { expectedRevision: 0, idempotencyKey: randomUUID() };
  const shared = { ...mutation, stage: "translate" };
  for (const size of [100, 101, 1000, 1001]) {
    const imageIds = Array.from({ length: size }, () => randomUUID());
    const pageHeads = imageIds.map((imageId) => ({
      imageId,
      generation: 1,
      draftRevision: 0,
    }));
    const clear = {
      confirmClearDraft: true,
      impactImageIds: imageIds,
      impactTranslationHeads: pageHeads,
    };
    for (const input of [
      plainToInstance(JoinWorkStageDto, { ...shared, imageIds }),
      plainToInstance(LeaveWorkStageDto, { ...shared, ...clear }),
      plainToInstance(UpdateStageAssignmentsDto, { ...shared, imageIds }),
      plainToInstance(UpdateWorkCollaborationDto, {
        ...mutation,
        collaborationMode: "multi",
        retainedTranslationImageIds: imageIds,
        retainedTypesetImageIds: imageIds,
      }),
      plainToInstance(SubmitWorkStageDto, {
        ...shared,
        pageHeads,
        expectedEditorEpoch: 0,
      }),
      plainToInstance(CompleteStageContributionDto, {
        ...shared,
        pageHeads,
        expectedEditorEpoch: 0,
      }),
    ]) {
      const errors = validateSync(input, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      assert.equal(
        errors.length === 0,
        size <= 1000,
        [input.constructor.name, size, ...errors.map((e) => e.property)].join(
          " ",
        ),
      );
    }
  }
});

test("direct, resumable and mapped typeset uploads accept the same per-work page limit", () => {
  for (const count of [101, 1000, 1001]) {
    const files = Array.from({ length: count }, (_, i) => ({
      sourceName: `file-${i + 1}.png`,
      checksum: "a".repeat(64),
      size: 15,
      contentType: "image/png",
    }));
    const mappings = files.map(() => ({
      position: "page",
      workImageId: randomUUID(),
      imageId: randomUUID(),
    }));
    const sourceImageIds = JSON.stringify(mappings.map((m) => m.workImageId));
    for (const dto of [
      plainToInstance(CreateDirectUploadDto, {
        purpose: "typeset_single",
        resourceId: randomUUID(),
        expectedRevision: 2,
        sourceImageIds,
        files,
      }),
      plainToInstance(CreateTypesetUploadSessionDto, { files }),
      plainToInstance(ApplyTypesetImportDto, {
        expectedRevision: 1,
        idempotencyKey: randomUUID(),
        sessionId: randomUUID(),
        mappings,
      }),
    ]) {
      const errors = validateSync(dto, {
        whitelist: true,
        forbidNonWhitelisted: true,
      });
      assert.equal(
        !errors.length,
        count <= 1000,
        [dto.constructor.name, count, ...errors.map((e) => e.property)].join(
          " ",
        ),
      );
    }
  }
});

test("a long upload does not issue every signed URL request at once or reorder the result", async () => {
  const ids = Array.from({ length: 1000 }, (_, index) => index);
  let active = 0,
    peak = 0;
  const values = await mapStorageBatches(ids, async (index) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    if (index % 3 === 0) await Promise.resolve();
    active--;
    return index;
  });
  assert.equal(peak, 6);
  assert.deepEqual(values, ids);
});

test("explicit null, malformed and repeated page heads cannot authorize a submission or deletion", () => {
  const head = { imageId: randomUUID(), generation: 1, draftRevision: 1 };
  const mutation = {
    stage: "translate",
    expectedRevision: 1,
    idempotencyKey: randomUUID(),
  };
  for (const invalid of [
    null,
    [null],
    [[]],
    [{ ...head, draftRevision: -1 }],
    [head, head],
  ]) {
    for (const input of [
      plainToInstance(SubmitWorkStageDto, {
        ...mutation,
        expectedEditorEpoch: 1,
        pageHeads: invalid,
      }),
      plainToInstance(CompleteStageContributionDto, {
        ...mutation,
        expectedEditorEpoch: 1,
        pageHeads: invalid,
      }),
      plainToInstance(LeaveWorkStageDto, {
        ...mutation,
        impactTranslationHeads: invalid,
      }),
    ]) {
      assert.ok(
        validateSync(input).length > 0,
        input.constructor.name + " should reject " + JSON.stringify(invalid),
      );
    }
  }
});
