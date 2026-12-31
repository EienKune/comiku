import {
  candidateBaseWhere,
  normalizeCandidateFilter,
} from "../candidates/candidate-query.js";
import { Inject, Injectable } from "@nestjs/common";
import { permissionsFor } from "../common/access.js";
import { businessEventScope } from "../audit/business-audit.scope.js";
import { PrismaService } from "../database/prisma.service.js";
import {
  ReviewStatus,
  WorkflowStatus,
  WorkStage,
} from "../generated/prisma/client.js";
import type { DashboardSummaryDto } from "./dashboard.dto.js";

@Injectable()
export class DashboardService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  async summary(actorId: string): Promise<DashboardSummaryDto> {
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: actorId },
      select: { roles: { select: { role: true } } },
    });
    const roles = user.roles.map(({ role }) => role);
    const [workflowGroups, myWorkflowGroups, reviewGroups, activity] =
      await Promise.all([
        this.db.work.groupBy({
          by: ["workflowStatus"],
          _count: { _all: true },
        }),
        this.db.work.groupBy({
          by: ["workflowStatus"],
          where: { stageParticipants: { some: { userId: actorId } } },
          _count: { _all: true },
        }),
        this.db.work.groupBy({ by: ["reviewStatus"], _count: { _all: true } }),
        this.db.workEvent.findMany({
          where: businessEventScope(actorId, roles),
          include: {
            work: { select: { title: true, workNumber: true } },
            actor: { select: { displayName: true } },
          },
          orderBy: { createdAt: "desc" },
          take: 10,
        }),
      ]);
    const permissions = permissionsFor(roles, false);
    const pendingCandidates = permissions.includes("candidates:read")
      ? (
          await this.db.$queryRaw<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM candidate_posts c
        JOIN authors a ON a.id=c.author_id WHERE ${candidateBaseWhere(normalizeCandidateFilter({}))}`
        )[0].count
      : null;
    const workflowMap = new Map(
      workflowGroups.map((item) => [item.workflowStatus, item._count._all]),
    );
    const reviewMap = new Map(
      reviewGroups.map((item) => [item.reviewStatus, item._count._all]),
    );
    const myWorkflowMap = new Map(
      myWorkflowGroups.map((item) => [item.workflowStatus, item._count._all]),
    );
    return {
      totalWorks: workflowGroups.reduce(
        (total, item) =>
          total +
          (item.workflowStatus === WorkflowStatus.archived
            ? 0
            : item._count._all),
        0,
      ),
      workflowCounts: Object.values(WorkflowStatus).map((status) => ({
        status,
        count: workflowMap.get(status) ?? 0,
      })),
      myWorkflowCounts: Object.values(WorkflowStatus).map((status) => ({
        status,
        count: myWorkflowMap.get(status) ?? 0,
      })),
      reviewCounts: Object.values(ReviewStatus).map((status) => ({
        status,
        count: reviewMap.get(status) ?? 0,
      })),
      pendingCandidates,
      myParticipatingWorks: myWorkflowGroups.reduce(
        (count, group) => count + group._count._all,
        0,
      ),
      recentActivity: activity.map((event) => ({
        id: event.id,
        workId: event.workId,
        workTitle: event.work.title ?? `#${event.work.workNumber} · 待定标题`,
        action: event.action,
        stage: activityStage(event.detail),
        actorName: event.actor?.displayName ?? null,
        createdAt: event.createdAt.toISOString(),
      })),
    };
  }
}

function activityStage(detail: unknown) {
  if (typeof detail !== "object" || !detail || !("stage" in detail))
    return null;
  return (
    Object.values(WorkStage).find((stage) => stage === detail.stage) ?? null
  );
}
