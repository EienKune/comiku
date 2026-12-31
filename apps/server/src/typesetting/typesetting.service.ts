import { mapStorageBatches } from "../files/map-storage-batches.js";
import { createHash } from "node:crypto";
import { formalMaterialDocument } from "./formal-materials.js";
import {
  lockVerifiedTypesetSession,
  verifiedTypesetImages,
  verifiedTypesetImage,
  type VerifiedImageSelection,
} from "./verified-typeset-image.js";
import { assertUnifiedHandoffCurrent } from "./typeset-material-identity.js";
import { prefetchHandoffImages } from "./handoff-prefetch.js";
import { DirectUploadsService } from "../transfers/direct-uploads.service.js";
import { DownloadsService } from "../transfers/downloads.service.js";
import { assertCurrentHandoff } from "../workflow/revision-policy.js";
import { assertProductionWritable } from "../workflow/review-policy.js";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  Prisma,
  ReviewCaseStatus,
  ReviewResolution,
  Role,
  ReviewStatus,
  WorkEventAction,
  WorkStage,
  WorkflowStatus,
} from "../generated/prisma/client.js";
import { PrismaService } from "../database/prisma.service.js";
import { FileObjectsService } from "../files/file-objects.service.js";
import { TranslationsService } from "../translations/translations.service.js";
import {
  createTypesetHandoffArchive,
  typesetHandoffPackageFileName,
} from "./handoff-package.js";
import {
  encodeLabelPlus,
  LabelPlusParseError,
} from "../labelplus/labelplus-codec.js";
import type {
  AdoptTypesetVersionDto,
  CreateTypesetHandoffPackageDto,
  CreateTypesetVersionDto,
  DeleteTypesetVersionDto,
  ManageTypesetVersionDto,
  TypesetHandoffPackageDto,
  TypesetVersionDto,
  TypesetVersionListDto,
} from "./typesetting.dto.js";
import { TypesetVersionUploadMode } from "./typesetting.dto.js";
import { prepareTypesetImages } from "./typeset-image-upload.js";
import { MAX_TYPESET_VERSION_BYTES } from "../workflow/page-limits.js";
import type { ManualUploadFile } from "../candidates/manual-candidate-upload.js";
import type { TypesetHandoffManifestDto } from "./typeset-batch.dto.js";
import {
  lockTypesetWorkTx,
  typesetActorTx,
  type TypesetMutation,
} from "./typeset-page-workflow.js";

const typesetVersionRetentionMs = 30 * 24 * 60 * 60 * 1000;

@Injectable()
export class TypesettingService {
  onModuleInit() {
    this.directUploads?.register("typeset_single", (session, files) => {
      const options = session.options as {
        mode: TypesetVersionUploadMode;
        note: string | null;
        sourceImageIds: string;
      };
      return this.createVersion(
        session.actorId,
        session.resourceId,
        files,
        {
          expectedRevision: session.expectedRevision,
          idempotencyKey: session.id,
          mode: options.mode,
          note: options.note ?? undefined,
          sourceImageIds: options.sourceImageIds || undefined,
        },
        session.id,
      );
    });
    this.downloads?.register("handoff", {
      prepare: async (task, signal) => {
        signal.throwIfAborted();
        const pack = await (
          task.requireCurrentParticipation
            ? this.prepareBatchHandoff.bind(this)
            : this.createHandoffPackage.bind(this)
        )(
          task.actorId,
          task.workId,
          {
            expectedRevision: task.expectedRevision,
            expectedEditorEpoch: task.expectedEditorEpoch,
            idempotencyKey: task.idempotencyKey,
          },
          signal,
        );
        const record = await this.db.typesetHandoffPackage.findUniqueOrThrow({
          where: { id: pack.packageId },
        });
        return {
          fileObjectId: record.fileObjectId,
          packageId: record.id,
          fileName: record.fileName,
        };
      },
      deliver: (task) =>
        this.handoffDownloadUrl(
          task.actorId,
          task.workId,
          task.packageId!,
          {
            expectedRevision: task.expectedRevision,
            expectedEditorEpoch: task.expectedEditorEpoch,
          },
          task.id,
          task.requireCurrentParticipation,
        ),
    });
  }

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(FileObjectsService) private readonly files: FileObjectsService,
    @Inject(TranslationsService)
    private readonly translations: TranslationsService,
    @Optional()
    @Inject(DirectUploadsService)
    private readonly directUploads?: DirectUploadsService,
    @Optional()
    @Inject(DownloadsService)
    private readonly downloads?: DownloadsService,
  ) {}

  async handoffManifest(actorId: string): Promise<TypesetHandoffManifestDto> {
    const actor = await this.db.user.findFirst({
      where: {
        id: actorId,
        isActive: true,
        roles: { some: { role: Role.typesetter } },
      },
      select: { id: true },
    });
    if (!actor) throw new ForbiddenException("需要具备嵌字职务");
    const works = await this.db.work.findMany({
      where: {
        workflowStatus: {
          in: [WorkflowStatus.pending_typeset, WorkflowStatus.typesetting],
        },
        stageParticipants: {
          some: {
            userId: actorId,
            stage: WorkStage.typeset,
            leftAt: null,
            submittedAt: null,
          },
        },
      },
      select: {
        id: true,
        workNumber: true,
        title: true,
        revision: true,
        editorEpoch: true,
        reviewStatus: true,
        _count: { select: { images: true } },
      },
      orderBy: { workNumber: "desc" },
    });
    return {
      items: works.map((work) => ({
        workId: work.id,
        workNumber: work.workNumber,
        title: work.title,
        workRevision: work.revision,
        editorEpoch: work.editorEpoch,
        imageCount: work._count.images,
        canDownload:
          work.reviewStatus === ReviewStatus.normal && work._count.images > 0,
        unavailableReason:
          work.reviewStatus !== ReviewStatus.normal
            ? "审核中或阻塞，暂不可交接"
            : work._count.images === 0
              ? "作品没有原图"
              : null,
      })),
    };
  }

  async prepareBatchHandoff(
    actorId: string,
    workId: string,
    input: CreateTypesetHandoffPackageDto,
    signal?: AbortSignal,
  ) {
    await this.assertBatchHandoff(actorId, workId, input);
    return this.createHandoffPackage(actorId, workId, input, signal);
  }

  private async assertBatchHandoff(
    actorId: string,
    workId: string,
    input: Pick<
      CreateTypesetHandoffPackageDto,
      "expectedRevision" | "expectedEditorEpoch"
    >,
  ) {
    const actor = await this.db.user.findFirst({
      where: {
        id: actorId,
        isActive: true,
        roles: { some: { role: Role.typesetter } },
      },
      select: { id: true },
    });
    const work = await this.db.work.findFirst({
      where: {
        id: workId,
        workflowStatus: {
          in: [WorkflowStatus.pending_typeset, WorkflowStatus.typesetting],
        },
        stageParticipants: {
          some: {
            userId: actorId,
            stage: WorkStage.typeset,
            leftAt: null,
            submittedAt: null,
          },
        },
      },
      select: {
        revision: true,
        editorEpoch: true,
        reviewStatus: true,
        _count: { select: { images: true } },
      },
    });
    if (!actor || !work)
      throw new ForbiddenException("需要具备嵌字职务并认领当前待办");
    if (work.reviewStatus !== ReviewStatus.normal || !work._count.images)
      throw new ConflictException("审核中、阻塞或没有原图，当前不能交接");
    if (
      work.revision !== input.expectedRevision ||
      work.editorEpoch !== input.expectedEditorEpoch
    ) {
      throw new ConflictException("交接清单已过期，请重新预览确认");
    }
  }

  async createHandoffPackage(
    actorId: string,
    workId: string,
    input: CreateTypesetHandoffPackageDto,
    signal?: AbortSignal,
  ): Promise<TypesetHandoffPackageDto> {
    await this.translations.assertCanExportHandoffMaterials(actorId, workId);
    const production = await this.db.work.findUnique({ where: { id: workId } });
    if (!production) throw new NotFoundException("作品不存在");
    assertProductionWritable(production);
    const materialTextId =
      production.requiredHandoffVersionId ??
      (
        await this.db.translationVersion.findFirst({
          where: { workId },
          orderBy: { versionNumber: "desc" },
          select: { id: true },
        })
      )?.id ??
      null;
    if (!materialTextId)
      throw new ConflictException("作品尚无正式译文，请先提交翻译或校对");
    const replay = await this.db.typesetHandoffPackage.findUnique({
      where: {
        workId_kind_idempotencyKey: {
          workId,
          kind: "unified_handoff",
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (replay) {
      if (
        replay.sourceAssetRevision !== production.sourceAssetRevision ||
        replay.translationVersionId !== materialTextId
      )
        throw new ConflictException("材料已更新，请重新生成");
      await assertUnifiedHandoffCurrent(this.db, production, replay.id);
      if (!(await this.files.exists(replay.fileObjectId)))
        throw new ConflictException("交接包文件已失效，请重新生成");
      return this.packageDto(replay);
    }
    if (
      production.revision !== input.expectedRevision ||
      production.editorEpoch !== input.expectedEditorEpoch
    )
      throw new ConflictException("作品已更新，请刷新材料清单");
    const cached = await this.db.typesetHandoffPackage.findFirst({
      where: {
        workId,
        kind: "unified_handoff",
        sourceAssetRevision: production.sourceAssetRevision,
        translationVersionId: materialTextId,
        editorEpoch: {
          in: production.typesetHandoffStartedAt
            ? [production.editorEpoch, production.editorEpoch - 1]
            : [production.editorEpoch],
        },
        createdAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) },
        fileObject: { lifecycleStatus: "active", deletedAt: null },
      },
      orderBy: { createdAt: "desc" },
    });
    if (cached && (await this.files.exists(cached.fileObjectId)))
      return this.packageDto(cached);

    const work = await this.db.work.findUnique({
      where: { id: workId },
      select: {
        workNumber: true,
        title: true,
        revision: true,
        editorEpoch: true,
        requiredHandoffVersionId: true,
        workflowStatus: true,
        images: {
          orderBy: { orderIndex: "asc" },
          select: {
            id: true,
            originalFileObjectId: true,
            originalFileObject: { select: { contentType: true } },
          },
        },
      },
    });
    if (!work) throw new NotFoundException("作品不存在");
    if (
      work.workflowStatus !== WorkflowStatus.pending_typeset &&
      work.workflowStatus !== WorkflowStatus.typesetting
    ) {
      throw new ConflictException("作品当前不在嵌字交接阶段");
    }
    if (
      work.revision !== input.expectedRevision ||
      work.editorEpoch !== input.expectedEditorEpoch
    ) {
      throw new ConflictException("作品状态或正式版本已变化，请刷新后重新导出");
    }
    if (!work.images.length)
      throw new ConflictException("作品没有可导出的原图");

    const formalVersion = await this.db.translationVersion.findUniqueOrThrow({
      where: { id: materialTextId, workId },
      include: { entries: { orderBy: { orderIndex: "asc" } } },
    });
    const document = formalMaterialDocument(
      work.workNumber,
      work.images,
      formalVersion.entries,
    );
    let translationBody: Uint8Array;
    try {
      translationBody = encodeLabelPlus(document);
    } catch (error) {
      if (error instanceof LabelPlusParseError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    const markerCount = document.images.reduce(
      (count, image) => count + image.markers.length,
      0,
    );
    const archive = await createTypesetHandoffArchive(
      prefetchHandoffImages(
        work.images,
        async (image, readSignal) => {
          const stored = await this.files.readStream(
            image.originalFileObjectId,
            readSignal,
          );
          return {
            contentType: image.originalFileObject.contentType,
            body: stored.body,
          };
        },
        signal,
      ),
      work.workNumber,
      translationBody,
    );
    const fileName = typesetHandoffPackageFileName(work.workNumber);
    let stored: Awaited<ReturnType<FileObjectsService["storePath"]>>;
    try {
      signal?.throwIfAborted();
      stored = await this.files.storePath({
        path: archive.path,
        contentType: "application/zip",
        bucketScope: "works",
        kind: "typeset-handoff-package",
        sourceName: fileName,
        createdById: actorId,
      });
    } finally {
      await archive.cleanup();
    }
    let storedFileLinked = false;
    try {
      const record = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM works WHERE id = ${workId}::uuid FOR UPDATE`,
        );
        const existing = await tx.typesetHandoffPackage.findUnique({
          where: {
            workId_kind_idempotencyKey: {
              workId,
              kind: "unified_handoff",
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (existing) return existing;
        const current = await tx.work.findUnique({ where: { id: workId } });
        if (!current) throw new NotFoundException("作品不存在");
        assertProductionWritable(current);
        if (
          current.revision !== input.expectedRevision ||
          current.editorEpoch !== input.expectedEditorEpoch
        ) {
          throw new ConflictException(
            "作品状态或正式版本已变化，请刷新后重新导出",
          );
        }
        return tx.typesetHandoffPackage.create({
          data: {
            workId,
            fileObjectId: stored.id,
            kind: "unified_handoff",
            fileName,
            imageCount: work.images.length,
            markerCount,
            workRevision: current.revision,
            sourceAssetRevision: current.sourceAssetRevision,
            editorEpoch: current.editorEpoch,
            translationVersionId: materialTextId,
            idempotencyKey: input.idempotencyKey,
            createdById: actorId,
          },
        });
      });
      storedFileLinked = record.fileObjectId === stored.id;
      if (!storedFileLinked) {
        await this.files.purgeUnreferenced(stored.id);
      }
      return this.packageDto(record);
    } catch (error) {
      if (!storedFileLinked) {
        await this.files.purgeUnreferenced(stored.id).catch(() => undefined);
      }
      throw error;
    }
  }

  private async authorizeHandoffPackage(
    actorId: string,
    workId: string,
    packageId: string,
    batchBaseline?: Pick<
      CreateTypesetHandoffPackageDto,
      "expectedRevision" | "expectedEditorEpoch"
    >,
  ) {
    await this.translations.assertCanExportHandoffMaterials(actorId, workId);
    const production = await this.db.work.findUnique({ where: { id: workId } });
    if (!production) throw new NotFoundException("作品不存在");
    assertProductionWritable(production);
    if (batchBaseline)
      await this.assertBatchHandoff(actorId, workId, batchBaseline);
    const record = await this.db.typesetHandoffPackage.findFirst({
      where: { id: packageId, workId, kind: "unified_handoff" },
      select: {
        id: true,
        fileObjectId: true,
        fileName: true,
        workRevision: true,
        editorEpoch: true,
        translationVersionId: true,
        sourceAssetRevision: true,
      },
    });
    if (!record) throw new NotFoundException("嵌字交接包不存在");
    const work = await this.db.work.findUnique({
      where: { id: workId },
      select: {
        revision: true,
        editorEpoch: true,
        typesetHandoffStartedAt: true,
        requiredHandoffVersionId: true,
        sourceAssetRevision: true,
      },
    });
    if (!work) throw new NotFoundException("作品不存在");
    await assertUnifiedHandoffCurrent(
      this.db,
      { id: workId, ...work },
      record.id,
    );
    return { record, work };
  }

  async readHandoffPackage(
    actorId: string,
    workId: string,
    packageId: string,
    baseline?: Pick<
      CreateTypesetHandoffPackageDto,
      "expectedRevision" | "expectedEditorEpoch"
    >,
  ) {
    const { record, work } = await this.authorizeHandoffPackage(
      actorId,
      workId,
      packageId,
      baseline,
    );
    const stored = await this.files.read(record.fileObjectId);
    await this.translations.beginTypesetHandoff(actorId, workId, {
      material: "unified_handoff",
      fileId: record.id,
      expectedRevision: baseline?.expectedRevision ?? work.revision,
      expectedEditorEpoch: baseline?.expectedEditorEpoch ?? work.editorEpoch,
      requireCurrentParticipation: Boolean(baseline),
    });
    return { fileName: record.fileName, body: stored.body };
  }

  async handoffDownloadUrl(
    actorId: string,
    workId: string,
    packageId: string,
    baseline?: Pick<
      CreateTypesetHandoffPackageDto,
      "expectedRevision" | "expectedEditorEpoch"
    >,
    downloadTaskId?: string,
    requireCurrentParticipation = true,
  ) {
    const delivered = downloadTaskId
      ? await this.db.downloadPreparation.findFirst({
          where: { id: downloadTaskId, actorId, workId, packageId },
        })
      : null;
    if (delivered?.deliveredAt) {
      const current = await this.db.work.findUniqueOrThrow({
        where: { id: workId },
      });
      baseline = {
        expectedRevision: current.revision,
        expectedEditorEpoch: current.editorEpoch,
      };
    }
    const { record, work } = await this.authorizeHandoffPackage(
      actorId,
      workId,
      packageId,
      requireCurrentParticipation ? baseline : undefined,
    );
    // Signing must succeed before the existing authoritative handoff boundary advances.
    const signed = await this.files.signedDownloadUrl(
      record.fileObjectId,
      record.fileName,
    );
    if (requireCurrentParticipation) {
      await this.translations.beginTypesetHandoff(actorId, workId, {
        downloadTaskId,
        material: "unified_handoff",
        fileId: record.id,
        expectedRevision: baseline?.expectedRevision ?? work.revision,
        expectedEditorEpoch: baseline?.expectedEditorEpoch ?? work.editorEpoch,
        requireCurrentParticipation:
          requireCurrentParticipation && Boolean(baseline),
      });
    }
    return { ...signed, fileName: record.fileName };
  }

  async listVersions(workId: string): Promise<TypesetVersionListDto> {
    const work = await this.db.work.findUnique({
      where: { id: workId },
      select: {
        revision: true,
        currentTypesetVersionId: true,
        requiredHandoffVersionId: true,
        typesetVersions: {
          orderBy: { versionNumber: "desc" },
          include: {
            uploadedBy: { select: { displayName: true } },
            images: {
              orderBy: { orderIndex: "asc" },
              include: { fileObject: { select: { size: true } } },
            },
          },
        },
      },
    });
    if (!work) throw new NotFoundException("作品不存在");
    return {
      items: work.typesetVersions.map((version) =>
        this.versionDto(
          version,
          work.currentTypesetVersionId,
          work.requiredHandoffVersionId,
        ),
      ),
      currentVersionId: work.currentTypesetVersionId,
      workRevision: work.revision,
    };
  }

  // Called only inside the upload session's transaction after its authoritative
  // participant, review, handoff and frozen-baseline checks under the work lock.
  async createStagedVersionTx(
    tx: Prisma.TransactionClient,
    actorId: string,
    work: {
      id: string;
      workflowStatus: WorkflowStatus;
      reviewStatus: ReviewStatus;
    },
    idempotencyKey: string,
    images: {
      fileObjectId: string;
      sourceName: string;
      width: number;
      height: number;
    }[],
  ) {
    const replay = await tx.typesetImageVersion.findUnique({
      where: { workId_idempotencyKey: { workId: work.id, idempotencyKey } },
    });
    if (replay) return replay.id;
    const latest = await tx.typesetImageVersion.aggregate({
      where: { workId: work.id },
      _max: { versionNumber: true },
    });
    const baselineWork = await tx.work.findUniqueOrThrow({
      where: { id: work.id },
    });
    if (baselineWork.collaborationMode === "multi")
      throw new ConflictException("多人批量上传必须按当前页分工保存");
    await assertCurrentHandoff(tx, baselineWork);
    const textVersion =
      baselineWork.requiredHandoffVersionId ??
      (
        await tx.translationVersion.findFirst({
          where: { workId: work.id },
          orderBy: { versionNumber: "desc" },
          select: { id: true },
        })
      )?.id;
    const version = await tx.typesetImageVersion.create({
      data: {
        workId: work.id,
        sourceTranslationVersionId: textVersion,
        reviewedTranslationVersionId: textVersion,
        textReviewedAt: new Date(),
        versionNumber: (latest._max.versionNumber ?? 0) + 1,
        idempotencyKey,
        uploadedById: actorId,
        automaticallySorted: false,
        images: {
          createMany: {
            data: images.map((image, orderIndex) => ({
              fileObjectId: image.fileObjectId,
              sourceName: image.sourceName,
              width: image.width,
              height: image.height,
              orderIndex,
              workImageId: null,
            })),
          },
        },
      },
    });
    await tx.work.update({
      where: { id: work.id },
      data: { currentTypesetVersionId: version.id, revision: { increment: 1 } },
    });
    await tx.workEvent.create({
      data: {
        workId: work.id,
        actorId,
        action: WorkEventAction.typeset_version_uploaded,
        fromWorkflowStatus: work.workflowStatus,
        toWorkflowStatus: work.workflowStatus,
        fromReviewStatus: work.reviewStatus,
        toReviewStatus: work.reviewStatus,
        idempotencyKey,
        detail: {
          operation: "typeset-version-upload",
          mode: "new_version",
          versionId: version.id,
          versionNumber: version.versionNumber,
          imageCount: images.length,
          linkedSourceImageCount: 0,
          source: "typeset-batch-upload",
        },
      },
    });
    return version.id;
  }

  async createVersion(
    actorId: string,
    workId: string,
    files: ManualUploadFile[],
    input: CreateTypesetVersionDto,
    uploadSessionId?: string,
  ): Promise<TypesetVersionListDto> {
    const mode = await this.db.work.findUniqueOrThrow({
      where: { id: workId },
      select: { collaborationMode: true },
    });
    if (mode.collaborationMode === "multi")
      throw new ConflictException("多人作品请使用页映射保存，不能整作覆盖");
    const replay = await this.db.typesetImageVersion.findUnique({
      where: {
        workId_idempotencyKey: { workId, idempotencyKey: input.idempotencyKey },
      },
      select: { id: true },
    });
    if (replay) return this.listVersions(workId);
    await this.assertCanUploadVersion(actorId, workId);
    let prepared;
    try {
      prepared = prepareTypesetImages(files);
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "无法读取成图文件",
      );
    }
    const sourceImageIds = this.parseSourceImageIds(
      input.sourceImageIds,
      files.length,
    );
    const work = await this.db.work.findUnique({
      where: { id: workId },
      select: {
        revision: true,
        workflowStatus: true,
        typesetHandoffStartedAt: true,
        currentTypesetVersionId: true,
        images: {
          orderBy: { orderIndex: "asc" },
          select: { id: true },
        },
      },
    });
    if (!work) throw new NotFoundException("作品不存在");
    if (work.revision !== input.expectedRevision) {
      throw new ConflictException("作品已更新，请刷新后重新上传");
    }
    if (work.workflowStatus !== WorkflowStatus.typesetting) {
      throw new ConflictException("需要先开始嵌字阶段才能上传成图");
    }
    if (!work.typesetHandoffStartedAt) {
      throw new ConflictException("请先取得统一嵌字交接包");
    }
    const workImageIds = new Set(work.images.map((image) => image.id));
    if (sourceImageIds.some((id) => id !== null && !workImageIds.has(id))) {
      throw new BadRequestException("来源原图不属于当前作品");
    }
    const linkedSourceIds = sourceImageIds.filter(
      (id): id is string => id !== null,
    );
    if (new Set(linkedSourceIds).size !== linkedSourceIds.length) {
      throw new BadRequestException("同一成图版本不能重复关联同一张来源原图");
    }
    if (
      input.mode === TypesetVersionUploadMode.replace_current &&
      !work.currentTypesetVersionId
    ) {
      throw new ConflictException("当前没有可覆盖的成图版本，请选择新增版本");
    }

    const storedFiles: Awaited<ReturnType<FileObjectsService["store"]>>[] = [];
    let linked = false;
    try {
      for (const image of prepared.images) {
        storedFiles.push(
          await this.files.store({
            body: image.body,
            contentType: image.contentType,
            bucketScope: "works",
            kind: "typeset-result",
            sourceName: image.sourceName,
            createdById: actorId,
          }),
        );
      }
      linked = await this.db.$transaction(async (tx) => {
        return this.writeSingleVersionTx(
          tx,
          actorId,
          workId,
          input,
          prepared.automaticallySorted,
          async () =>
            prepared.images.map((image, index) => ({
              fileObjectId: storedFiles[index].id,
              sourceName: image.sourceName,
              width: image.width,
              height: image.height,
              workImageId: sourceImageIds[image.uploadIndex],
            })),
          uploadSessionId,
        );
      });
    } finally {
      if (!linked)
        await mapStorageBatches(storedFiles, (file) =>
          this.files.purgeUnreferenced(file.id).catch(() => undefined),
        );
    }
    return this.listVersions(workId);
  }

  async adoptVerifiedVersion(
    actorId: string,
    workId: string,
    input: AdoptTypesetVersionDto,
  ) {
    const sourceIds = this.parseSourceImageIds(
      JSON.stringify(input.sourceImageIds),
      input.imageIds.length,
    );
    const identity = createHash("sha256")
      .update(
        JSON.stringify([
          input.sessionId,
          input.imageIds,
          sourceIds,
          input.mode,
          input.note ?? null,
        ]),
      )
      .digest("hex");
    await this.db.$transaction(async (tx) => {
      await lockVerifiedTypesetSession(tx, actorId, input.sessionId);
      return this.writeSingleVersionTx(
        tx,
        actorId,
        workId,
        input,
        false,
        async () => {
          const images = await verifiedTypesetImages(
            tx,
            actorId,
            input.sessionId,
            input.imageIds,
          );
          if (
            images.reduce((n, image) => n + image.size, 0) >
            MAX_TYPESET_VERSION_BYTES
          )
            throw new BadRequestException("完整成图不能超过 1 GiB");
          return images.map((image, index) => ({
            fileObjectId: image.fileObjectId,
            sourceName: image.sourceName,
            width: image.width,
            height: image.height,
            workImageId: sourceIds[index],
          }));
        },
        undefined,
        identity,
      );
    });
    return this.listVersions(workId);
  }

  private async writeSingleVersionTx(
    tx: Prisma.TransactionClient,
    actorId: string,
    workId: string,
    input: Omit<CreateTypesetVersionDto, "sourceImageIds">,
    automaticallySorted: boolean,
    resolveImages: () => Promise<
      {
        fileObjectId: string;
        sourceName: string;
        width: number;
        height: number;
        workImageId: string | null;
      }[]
    >,
    uploadSessionId?: string,
    adoptionIdentity?: string,
  ) {
    if (uploadSessionId)
      await this.directUploads!.assertAdoptionLeaseTx(tx, uploadSessionId);
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${actorId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT user_id FROM user_roles WHERE user_id = ${actorId}::uuid FOR SHARE`;
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM works WHERE id = ${workId}::uuid FOR UPDATE`,
    );
    const existing = await tx.typesetImageVersion.findUnique({
      where: {
        workId_idempotencyKey: {
          workId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (existing) {
      if (adoptionIdentity) {
        const event = await tx.workEvent.findFirst({
          where: { workId, idempotencyKey: input.idempotencyKey },
          select: { detail: true },
        });
        if (
          existing.uploadedById !== actorId ||
          (event?.detail as { adoptionIdentity?: string } | null)
            ?.adoptionIdentity !== adoptionIdentity
        )
          throw new ConflictException("该操作编号已用于另一组图片");
      }
      return false;
    }
    if (
      !(await tx.user.count({
        where: {
          id: actorId,
          isActive: true,
          mustChangePassword: false,
          roles: { some: { role: "typesetter" } },
          workParticipations: {
            some: {
              workId,
              stage: "typeset",
              leftAt: null,
              submittedAt: null,
            },
          },
        },
      }))
    )
      throw new ForbiddenException("嵌字职务或当前认领已失效");
    const current = await tx.work.findUnique({ where: { id: workId } });
    if (!current) throw new NotFoundException("作品不存在");
    assertProductionWritable(current);
    if (current.collaborationMode === "multi")
      throw new ConflictException("多人作品不能通过整作版本上传覆盖页稿");
    await assertCurrentHandoff(tx, current);
    if (current.revision !== input.expectedRevision) {
      throw new ConflictException("作品已更新，请刷新后重新上传");
    }
    if (
      current.workflowStatus !== WorkflowStatus.typesetting ||
      !current.typesetHandoffStartedAt
    ) {
      throw new ConflictException("作品当前不能上传成图");
    }
    const images = await resolveImages();
    const links = images.flatMap((image) =>
      image.workImageId ? [image.workImageId] : [],
    );
    if (
      new Set(links).size !== links.length ||
      (links.length &&
        (await tx.workImage.count({ where: { workId, id: { in: links } } })) !==
          links.length)
    )
      throw new BadRequestException("关联原稿必须属于当前作品，且只能关联一次");
    const latest = await tx.typesetImageVersion.aggregate({
      where: { workId },
      _max: { versionNumber: true },
    });
    const versionNumber = (latest._max.versionNumber ?? 0) + 1;
    const version = await tx.typesetImageVersion.create({
      data: {
        workId,
        sourceTranslationVersionId:
          current.requiredHandoffVersionId ??
          (
            await tx.translationVersion.findFirst({
              where: { workId },
              orderBy: { versionNumber: "desc" },
              select: { id: true },
            })
          )?.id,
        reviewedTranslationVersionId:
          current.requiredHandoffVersionId ??
          (
            await tx.translationVersion.findFirst({
              where: { workId },
              orderBy: { versionNumber: "desc" },
              select: { id: true },
            })
          )?.id,
        textReviewedAt: new Date(),
        versionNumber,
        note: input.note ?? null,
        automaticallySorted: automaticallySorted,
        idempotencyKey: input.idempotencyKey,
        uploadedById: actorId,
        images: {
          createMany: {
            data: images.map((image, orderIndex) => ({
              ...image,
              orderIndex,
              sourceName: image.sourceName.slice(0, 255),
            })),
          },
        },
      },
    });
    const replacedVersionId =
      input.mode === TypesetVersionUploadMode.replace_current
        ? current.currentTypesetVersionId
        : null;
    if (input.mode === TypesetVersionUploadMode.replace_current) {
      if (!replacedVersionId) {
        throw new ConflictException("当前没有可覆盖的成图版本，请选择新增版本");
      }
      const publishedReference = await tx.publishRecord.findFirst({
        where: { typesetVersionId: replacedVersionId },
        select: { id: true },
      });
      if (publishedReference) {
        throw new ConflictException(
          "当前成图已被发布记录引用，请新增版本并单独设为当前",
        );
      }
      const reviewReference = await tx.workReviewCase.findFirst({
        where: { openedTypesetVersionId: replacedVersionId },
        select: { id: true },
      });
      if (reviewReference) {
        throw new ConflictException(
          "当前成图已被审核记录引用，请新增版本并单独设为当前",
        );
      }
      await tx.typesetImageVersion.update({
        where: { id: replacedVersionId },
        data: {
          deletedAt: new Date(),
          purgeAfter: new Date(Date.now() + typesetVersionRetentionMs),
          deletedById: actorId,
        },
      });
    }
    await tx.work.update({
      where: { id: workId },
      data: {
        currentTypesetVersionId: version.id,
        revision: { increment: 1 },
      },
    });
    await tx.workEvent.create({
      data: {
        workId,
        actorId,
        action: WorkEventAction.typeset_version_uploaded,
        fromWorkflowStatus: current.workflowStatus,
        toWorkflowStatus: current.workflowStatus,
        fromReviewStatus: current.reviewStatus,
        toReviewStatus: current.reviewStatus,
        idempotencyKey: input.idempotencyKey,
        detail: {
          operation: "typeset-version-upload",
          ...(adoptionIdentity ? { adoptionIdentity } : {}),
          mode: input.mode,
          versionId: version.id,
          versionNumber,
          imageCount: images.length,
          linkedSourceImageCount: links.length,
          automaticallySorted: automaticallySorted,
          replacedVersionId,
        },
      },
    });
    if (uploadSessionId)
      await this.directUploads!.completeTx(tx, uploadSessionId, {
        versionId: version.id,
      });
    return true;
  }

  async selectVersion(
    actorId: string,
    workId: string,
    versionId: string,
    input: ManageTypesetVersionDto,
  ) {
    await this.assertCanManageVersions(actorId, workId);
    await this.mutateVersion(
      actorId,
      workId,
      versionId,
      input,
      WorkEventAction.typeset_version_selected,
      "typeset-version-select",
      async (tx, work, version) => {
        if (work.workflowStatus !== WorkflowStatus.typesetting) {
          throw new ConflictException(
            "请先进入嵌字阶段并取消已有提交，再调整成图版本",
          );
        }
        if (version.deletedAt) {
          throw new ConflictException("已删除版本需要先恢复才能设为当前版本");
        }
        await this.assertPastReviewVersion(tx, workId, version.versionNumber);
        const currentWork = await tx.work.findUniqueOrThrow({
          where: { id: workId },
        });
        const candidate = await tx.typesetImageVersion.findUniqueOrThrow({
          where: { id: versionId },
        });
        if (
          currentWork.requiredHandoffVersionId &&
          candidate.reviewedTranslationVersionId !==
            currentWork.requiredHandoffVersionId
        )
          throw new ConflictException(
            "此成图基于旧材料，请先取得最新交接包并明确复核",
          );
        await tx.work.update({
          where: { id: workId },
          data: {
            currentTypesetVersionId: version.id,
            revision: { increment: 1 },
          },
        });
        return { versionNumber: version.versionNumber };
      },
    );
    return this.listVersions(workId);
  }

  async deleteVersion(
    actorId: string,
    workId: string,
    versionId: string,
    input: DeleteTypesetVersionDto,
  ) {
    await this.assertCanManageVersions(actorId, workId);
    await this.mutateVersion(
      actorId,
      workId,
      versionId,
      input,
      WorkEventAction.typeset_version_deleted,
      "typeset-version-delete",
      async (tx, work, version) => {
        if (work.workflowStatus !== WorkflowStatus.typesetting) {
          throw new ConflictException(
            "请先进入嵌字阶段并取消已有提交，再删除成图版本",
          );
        }
        if (version.deletedAt) throw new ConflictException("成图版本已经删除");
        const isCurrent = work.currentTypesetVersionId === version.id;
        if (isCurrent && !input.clearCurrent) {
          throw new ConflictException("请先切换当前版本，或明确清除当前成图");
        }
        const publishedReference = await tx.publishRecord.findFirst({
          where: { typesetVersionId: version.id },
          select: { id: true },
        });
        if (publishedReference) {
          throw new ConflictException("已被发布记录引用的成图版本不能删除");
        }
        const reviewReference = await tx.workReviewCase.findFirst({
          where: { openedTypesetVersionId: version.id },
          select: { id: true },
        });
        if (reviewReference) {
          throw new ConflictException("已被审核记录引用的成图版本不能删除");
        }
        const deletedAt = new Date();
        await tx.typesetImageVersion.update({
          where: { id: version.id },
          data: {
            deletedAt,
            purgeAfter: new Date(
              deletedAt.getTime() + typesetVersionRetentionMs,
            ),
            deletedById: actorId,
          },
        });
        await tx.work.update({
          where: { id: workId },
          data: {
            currentTypesetVersionId: isCurrent ? null : undefined,
            revision: { increment: 1 },
          },
        });
        return {
          versionNumber: version.versionNumber,
          wasCurrent: isCurrent,
          purgeAfter: new Date(
            deletedAt.getTime() + typesetVersionRetentionMs,
          ).toISOString(),
        };
      },
    );
    return this.listVersions(workId);
  }

  async restoreVersion(
    actorId: string,
    workId: string,
    versionId: string,
    input: ManageTypesetVersionDto,
  ) {
    await this.assertCanManageVersions(actorId, workId);
    await this.mutateVersion(
      actorId,
      workId,
      versionId,
      input,
      WorkEventAction.typeset_version_restored,
      "typeset-version-restore",
      async (tx, work, version) => {
        if (work.workflowStatus !== WorkflowStatus.typesetting) {
          throw new ConflictException(
            "请先进入嵌字阶段并取消已有提交，再恢复成图版本",
          );
        }
        if (!version.deletedAt)
          throw new ConflictException("成图版本没有被删除");
        if (version.purgeAfter && version.purgeAfter <= new Date()) {
          throw new ConflictException("成图版本已超过恢复期限");
        }
        await tx.typesetImageVersion.update({
          where: { id: version.id },
          data: { deletedAt: null, purgeAfter: null, deletedById: null },
        });
        await tx.work.update({
          where: { id: workId },
          data: { revision: { increment: 1 } },
        });
        return { versionNumber: version.versionNumber };
      },
    );
    return this.listVersions(workId);
  }

  async imageUrl(
    workId: string,
    versionId: string,
    imageId: string,
    variant: "original" | "thumbnail" = "original",
  ) {
    const image = await this.db.typesetImageVersionImage.findFirst({
      where: { id: imageId, versionId, version: { workId } },
      select: { fileObjectId: true },
    });
    if (!image) throw new NotFoundException("成图不存在");
    return this.files.imageUrl(image.fileObjectId, variant);
  }

  async replaceCurrentImage(
    actorId: string,
    workId: string,
    versionId: string,
    imageId: string,
    file: ManualUploadFile | undefined,
    input: TypesetMutation,
  ) {
    if (!file) throw new BadRequestException("请选择一张替换成图");
    let prepared;
    try {
      prepared = prepareTypesetImages([file]).images[0]!;
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : "成图无效",
      );
    }
    await this.db.$transaction((tx) => typesetActorTx(tx, actorId, workId));
    const stored = await this.files.store({
      body: prepared.body,
      contentType: prepared.contentType,
      bucketScope: "works",
      kind: "typeset-result",
      sourceName: prepared.sourceName,
      createdById: actorId,
    });
    try {
      return await this.replaceVersionImage(
        actorId,
        workId,
        versionId,
        imageId,
        input,
        {
          fileObjectId: stored.id,
          sourceName: prepared.sourceName,
          width: prepared.width,
          height: prepared.height,
          size: prepared.body.byteLength,
          checksum: stored.checksum,
        },
      );
    } finally {
      await this.files.purgeUnreferenced(stored.id).catch(() => undefined);
    }
  }

  async replaceVersionImage(
    actorId: string,
    workId: string,
    versionId: string,
    imageId: string,
    input: TypesetMutation,
    source:
      | VerifiedImageSelection
      | {
          fileObjectId: string;
          sourceName: string;
          width: number;
          height: number;
          size: number;
          checksum: string;
        },
  ) {
    const replacementIdentity =
      "sessionId" in source
        ? source.sessionId + "/" + source.uploadImageId
        : source.checksum;
    await this.db.$transaction(async (tx) => {
      if ("sessionId" in source)
        await lockVerifiedTypesetSession(tx, actorId, source.sessionId);
      await typesetActorTx(tx, actorId, workId);
      const { work, replay } = await lockTypesetWorkTx(tx, workId, input);
      if (replay) {
        const detail = replay.detail as {
          operation?: string;
          imageId?: string;
          previousVersionId?: string;
          replacementIdentity?: string;
        };
        if (
          replay.actorId !== actorId ||
          detail.operation !== "typeset-current-image-replace" ||
          detail.previousVersionId !== versionId ||
          detail.imageId !== imageId ||
          detail.replacementIdentity !== replacementIdentity
        )
          throw new ConflictException("幂等键冲突");
        return;
      }
      const replacement =
        "sessionId" in source
          ? await verifiedTypesetImage(tx, actorId, source)
          : source;
      if (work.collaborationMode !== "single")
        throw new ConflictException("多人修订须经过当前页分工校验");
      if (
        work.workflowStatus !== "pending_publish" ||
        work.currentTypesetVersionId !== versionId
      )
        throw new ConflictException("当前完整版本或阶段已变化，请重新查看");
      const original = await tx.typesetImageVersion.findFirstOrThrow({
        where: { id: versionId, workId, deletedAt: null },
        include: {
          images: {
            orderBy: { orderIndex: "asc" },
            include: { fileObject: true },
          },
        },
      });
      if (
        !original.images.some((i) => i.id === imageId) ||
        original.images.some(
          (i) =>
            i.fileObject.lifecycleStatus !== "active" || i.fileObject.deletedAt,
        )
      )
        throw new ConflictException("当前成图条目不存在或文件不可用");
      const keptSize = original.images.reduce(
        (bytes, image) =>
          bytes + (image.id === imageId ? 0 : Number(image.fileObject.size)),
        0,
      );
      if (keptSize + replacement.size > MAX_TYPESET_VERSION_BYTES)
        throw new ConflictException("完整成图不能超过 1 GiB");
      const latest = await tx.typesetImageVersion.aggregate({
        where: { workId },
        _max: { versionNumber: true },
      });
      const version = await tx.typesetImageVersion.create({
        data: {
          workId,
          versionNumber: (latest._max.versionNumber ?? 0) + 1,
          uploadedById: actorId,
          idempotencyKey: input.idempotencyKey,
          sourceTranslationVersionId: original.sourceTranslationVersionId,
          reviewedTranslationVersionId: original.reviewedTranslationVersionId,
          textReviewedAt: original.textReviewedAt,
          images: {
            createMany: {
              data: original.images.map((i) => ({
                orderIndex: i.orderIndex,
                workImageId: i.workImageId,
                supplementId: i.supplementId,
                supplementPosition: i.supplementPosition,
                fileObjectId:
                  i.id === imageId ? replacement.fileObjectId : i.fileObjectId,
                sourceName:
                  i.id === imageId ? replacement.sourceName : i.sourceName,
                width: i.id === imageId ? replacement.width : i.width,
                height: i.id === imageId ? replacement.height : i.height,
              })),
            },
          },
        },
      });
      await tx.work.update({
        where: { id: workId },
        data: {
          currentTypesetVersionId: version.id,
          revision: { increment: 1 },
        },
      });
      await tx.workEvent.create({
        data: {
          workId,
          actorId,
          action: "typeset_version_uploaded",
          idempotencyKey: input.idempotencyKey,
          fromWorkflowStatus: work.workflowStatus,
          toWorkflowStatus: work.workflowStatus,
          fromReviewStatus: work.reviewStatus,
          toReviewStatus: work.reviewStatus,
          detail: {
            operation: "typeset-current-image-replace",
            affectedPageNumbers: [
              original.images.find((i) => i.id === imageId)!.orderIndex + 1,
            ],
            affectsSupplement:
              original.images.find((i) => i.id === imageId)!.workImageId ===
              null,
            imageId,
            versionId: version.id,
            previousVersionId: versionId,
            replacementIdentity,
            isRevision: true,
            imageCount: original.images.length,
          },
        },
      });
    });
    return this.listVersions(workId);
  }

  private async assertCanUploadVersion(actorId: string, workId: string) {
    const user = await this.db.user.findUnique({
      where: { id: actorId },
      select: {
        roles: { select: { role: true } },
        workParticipations: {
          where: {
            workId,
            stage: WorkStage.typeset,
            submittedAt: null,
            leftAt: null,
          },
          select: { id: true },
        },
      },
    });
    const roles = new Set(user?.roles.map(({ role }) => role) ?? []);
    if (
      !user ||
      !roles.has(Role.typesetter) ||
      !user.workParticipations.length
    ) {
      throw new ForbiddenException("需要先加入当前作品的嵌字阶段");
    }
  }

  private async assertCanManageVersions(actorId: string, workId: string) {
    const user = await this.db.user.findUnique({
      where: { id: actorId },
      select: {
        roles: { select: { role: true } },
        workParticipations: {
          where: { workId, stage: WorkStage.typeset, leftAt: null },
          select: { id: true },
        },
      },
    });
    const roles = new Set(user?.roles.map(({ role }) => role) ?? []);
    if (
      !user ||
      (!roles.has(Role.admin) &&
        (!roles.has(Role.typesetter) || !user.workParticipations.length))
    ) {
      throw new ForbiddenException("没有管理此作品成图版本的权限");
    }
  }

  private async mutateVersion(
    actorId: string,
    workId: string,
    versionId: string,
    input: ManageTypesetVersionDto,
    action: WorkEventAction,
    operation: string,
    mutation: (
      tx: Prisma.TransactionClient,
      work: {
        revision: number;
        workflowStatus: WorkflowStatus;
        reviewStatus: "normal" | "needs_review" | "blocked";
        currentTypesetVersionId: string | null;
      },
      version: {
        id: string;
        versionNumber: number;
        deletedAt: Date | null;
        purgeAfter: Date | null;
      },
    ) => Promise<Record<string, unknown>>,
  ) {
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM works WHERE id = ${workId}::uuid FOR UPDATE`,
      );
      const existing = await tx.workEvent.findUnique({
        where: {
          workId_idempotencyKey: {
            workId,
            idempotencyKey: input.idempotencyKey,
          },
        },
      });
      if (existing) {
        const detail = existing.detail as { operation?: unknown };
        if (existing.action !== action || detail.operation !== operation) {
          throw new ConflictException("幂等键已用于其他作品操作");
        }
        return;
      }
      const work = await tx.work.findUnique({
        where: { id: workId },
        select: {
          collaborationMode: true,
          revision: true,
          workflowStatus: true,
          reviewStatus: true,
          currentTypesetVersionId: true,
        },
      });
      if (!work) throw new NotFoundException("作品不存在");
      assertProductionWritable(work);
      if (work.collaborationMode === "multi")
        throw new ConflictException(
          "多人作品历史版本仅供查看，请替换本人当前页",
        );
      if (work.workflowStatus === WorkflowStatus.published)
        throw new ConflictException("发布快照不能通过普通历史操作修改");
      if (work.revision !== input.expectedRevision) {
        throw new ConflictException("作品已更新，请刷新后重试");
      }
      if (work.workflowStatus === WorkflowStatus.archived) {
        throw new ConflictException("归档作品不能修改成图版本");
      }
      const version = await tx.typesetImageVersion.findFirst({
        where: { id: versionId, workId },
      });
      if (!version) throw new NotFoundException("成图版本不存在");
      const detail = await mutation(tx, work, version);
      const updated = await tx.work.findUniqueOrThrow({
        where: { id: workId },
        select: { workflowStatus: true },
      });
      await tx.workEvent.create({
        data: {
          workId,
          actorId,
          action,
          fromWorkflowStatus: work.workflowStatus,
          toWorkflowStatus: updated.workflowStatus,
          fromReviewStatus: work.reviewStatus,
          toReviewStatus: work.reviewStatus,
          idempotencyKey: input.idempotencyKey,
          detail: { operation, versionId, ...detail },
        },
      });
    });
  }

  private async assertPastReviewVersion(
    tx: Prisma.TransactionClient,
    workId: string,
    versionNumber: number,
  ) {
    const review = await tx.workReviewCase.findFirst({
      where: {
        workId,
        status: ReviewCaseStatus.resolved,
        resolution: ReviewResolution.revise,
        openedTypesetVersionId: { not: null },
      },
      orderBy: [{ resolvedAt: "desc" }, { createdAt: "desc" }],
      include: {
        openedTypesetVersion: { select: { versionNumber: true } },
      },
    });
    const boundary = review?.openedTypesetVersion?.versionNumber;
    if (boundary !== undefined && versionNumber <= boundary) {
      throw new ConflictException(
        `审核返工后不能重新选择 v${boundary} 或更早的成图版本`,
      );
    }
  }

  private versionDto(
    version: {
      id: string;
      versionNumber: number;
      note: string | null;
      automaticallySorted: boolean;
      sourceTranslationVersionId: string | null;
      reviewedTranslationVersionId: string | null;
      uploadedById: string;
      uploadedBy: { displayName: string };
      deletedAt: Date | null;
      purgeAfter: Date | null;
      createdAt: Date;
      images: {
        id: string;
        workImageId: string | null;
        supplementId: string | null;
        supplementPosition: string | null;
        fileObject: { size: bigint };
        orderIndex: number;
        sourceName: string;
        width: number;
        height: number;
      }[];
    },
    currentVersionId: string | null,
    requiredTextVersionId: string | null,
  ): TypesetVersionDto {
    return {
      id: version.id,
      sourceTranslationVersionId: version.sourceTranslationVersionId,
      reviewedTranslationVersionId: version.reviewedTranslationVersionId,
      needsTextReview: Boolean(
        requiredTextVersionId &&
        requiredTextVersionId !== version.reviewedTranslationVersionId,
      ),
      versionNumber: version.versionNumber,
      note: version.note,
      automaticallySorted: version.automaticallySorted,
      isCurrent: version.id === currentVersionId,
      uploadedById: version.uploadedById,
      uploadedByName: version.uploadedBy.displayName,
      deletedAt: version.deletedAt?.toISOString() ?? null,
      purgeAfter: version.purgeAfter?.toISOString() ?? null,
      images: version.images.map((image) => ({
        id: image.id,
        size: Number(image.fileObject.size),
        workImageId: image.workImageId,
        supplementId: image.supplementId,
        supplementPosition: image.supplementPosition,
        orderIndex: image.orderIndex,
        sourceName: image.sourceName,
        width: image.width,
        height: image.height,
      })),
      createdAt: version.createdAt.toISOString(),
    };
  }

  private packageDto(record: {
    id: string;
    workId: string;
    fileName: string;
    imageCount: number;
    markerCount: number;
    workRevision: number;
    editorEpoch: number;
    createdAt: Date;
  }): TypesetHandoffPackageDto {
    return {
      packageId: record.id,
      fileName: record.fileName,
      downloadUrl: `/api/works/${record.workId}/typeset/handoff-packages/${record.id}`,
      imageCount: record.imageCount,
      markerCount: record.markerCount,
      workRevision: record.workRevision,
      editorEpoch: record.editorEpoch,
      createdAt: record.createdAt.toISOString(),
    };
  }

  private parseSourceImageIds(value: string | undefined, fileCount: number) {
    if (!value) return Array<string | null>(fileCount).fill(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new BadRequestException("来源原图关联格式无效");
    }
    if (!Array.isArray(parsed) || parsed.length !== fileCount) {
      throw new BadRequestException("来源原图关联必须与上传图片逐一对应");
    }
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (
      parsed.some(
        (item) =>
          item !== null && (typeof item !== "string" || !uuid.test(item)),
      )
    ) {
      throw new BadRequestException("来源原图关联必须是有效 UUID 或 null");
    }
    return parsed as (string | null)[];
  }
}
