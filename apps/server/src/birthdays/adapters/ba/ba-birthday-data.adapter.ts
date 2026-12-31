import {
  BirthdayDataAdapter,
  type BirthdayDataCatalog,
  type BirthdayReminderPublication,
} from "../../birthday-data.adapter.js";
import { createHash, randomUUID } from "node:crypto";
import { ConflictException, Inject, Injectable } from "@nestjs/common";
import { ENVIRONMENT, type Environment } from "../../../config/environment.js";
import { PrismaService } from "../../../database/prisma.service.js";
import { JobsService } from "../../../jobs/jobs.service.js";
import { assertNotificationAdministrator } from "../../../notifications/notification-engine.helpers.js";
import type {
  BackgroundJob,
  Prisma,
} from "../../../generated/prisma/client.js";
import type {
  BirthdayIdentity,
  BirthdayPerson,
  BirthdaySourceCounts,
} from "./providers/schaledb.js";
import { birthdayCalendar } from "../../birthday-calendar.js";
import { isBirthdayIdentityStatus } from "./providers/schaledb.js";
import { combineBirthdayCatalog } from "./providers/combined.js";
import { BirthdaySupplement } from "./birthday-supplement.js";
import { birthdayAvatarStrip } from "./birthday-avatars.js";
import {
  BIRTHDAY_RETRY_MS,
  BIRTHDAY_SCOPE,
} from "../../birthday-scheduling.js";

export { BIRTHDAY_SCOPE } from "../../birthday-scheduling.js";

const BIRTHDAY_SOURCE_MAX_AGE_MS = 48 * 60 * 60 * 1000;
export const BIRTHDAY_SYNC_KIND = "birthday_catalog_sync";
const HOUR = 3_600_000;
const unsafeText = (text: string) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text);

/** Persisted data is still checked before projecting it into an HTTP response. */
export function readBirthdayPeople(value: unknown): BirthdayPerson[] {
  if (!Array.isArray(value) || value.length > 2000)
    throw new Error("birthday_invalid_catalog");
  const keys = new Set<string>();
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new Error("birthday_invalid_catalog");
    const p = item as Record<string, unknown>;
    if (
      typeof p.key !== "string" ||
      !p.key ||
      p.key.length > 128 ||
      unsafeText(p.key) ||
      keys.has(p.key) ||
      typeof p.name !== "string" ||
      !p.name.trim() ||
      p.name.length > 128 ||
      unsafeText(p.name) ||
      !Array.isArray(p.aliases) ||
      p.aliases.length > 100 ||
      p.aliases.some(
        (a) => typeof a !== "string" || a.length > 256 || unsafeText(a),
      ) ||
      !Array.isArray(p.entryIds) ||
      p.entryIds.length > 100 ||
      p.entryIds.some((n) => !Number.isSafeInteger(n) || Number(n) < 1) ||
      typeof p.notificationEligible !== "boolean" ||
      !(
        p.originalEntryId === null ||
        (Number.isSafeInteger(p.originalEntryId) &&
          p.entryIds.includes(p.originalEntryId))
      )
    )
      throw new Error("birthday_invalid_catalog");
    if (p.avatarUrl !== undefined && p.avatarUrl !== null) {
      if (
        typeof p.avatarUrl !== "string" ||
        p.avatarUrl.length > 2048 ||
        unsafeText(p.avatarUrl)
      )
        throw new Error("birthday_invalid_catalog");
      let avatar: URL;
      try {
        avatar = new URL(p.avatarUrl);
      } catch {
        throw new Error("birthday_invalid_catalog");
      }
      if (
        avatar.origin !== "https://static.kivo.wiki" ||
        avatar.username ||
        avatar.password ||
        avatar.search ||
        avatar.hash ||
        !avatar.pathname.startsWith("/images/students/")
      )
        throw new Error("birthday_invalid_catalog");
    }
    let birthdaySource: BirthdayPerson["birthdaySource"];
    if (p.birthdaySource !== undefined) {
      if (
        !p.birthdaySource ||
        typeof p.birthdaySource !== "object" ||
        Array.isArray(p.birthdaySource)
      )
        throw new Error("birthday_invalid_catalog");
      const source = p.birthdaySource as Record<string, unknown>;
      if (source.source === "schaledb") birthdaySource = { source: "schaledb" };
      else if (
        source.source === "kivo" &&
        Number.isSafeInteger(source.entryId) &&
        Number(source.entryId) > 0 &&
        typeof source.profileHash === "string" &&
        /^[a-f0-9]{64}$/.test(source.profileHash)
      )
        birthdaySource = {
          source: "kivo",
          entryId: Number(source.entryId),
          profileHash: source.profileHash,
        };
      else throw new Error("birthday_invalid_catalog");
    }
    const month = p.month as number | null,
      day = p.day as number | null;
    if (
      (month === null) !== (day === null) ||
      (month !== null &&
        (!Number.isInteger(month) ||
          !Number.isInteger(day) ||
          month < 1 ||
          month > 12 ||
          day! < 1 ||
          new Date(Date.UTC(2000, month - 1, day!)).getUTCMonth() !==
            month - 1))
    )
      throw new Error("birthday_invalid_catalog");
    keys.add(p.key);
    return {
      key: p.key,
      name: p.name,
      aliases: p.aliases as string[],
      month,
      day,
      originalEntryId: p.originalEntryId as number | null,
      entryIds: p.entryIds as number[],
      notificationEligible: p.notificationEligible,
      ...(p.avatarUrl !== undefined
        ? { avatarUrl: p.avatarUrl as string | null }
        : {}),
      ...(birthdaySource ? { birthdaySource } : {}),
    };
  });
}

export function nextBirthdaySync(now: Date): Date {
  const current = birthdayCalendar([], now).today;
  const today = new Date(current + "T06:00:00+08:00");
  return today > now ? today : new Date(today.getTime() + 24 * HOUR);
}

interface ExternalBirthdayEvidence {
  personKey: string | null;
  status: string;
  profileHash: string | null;
  lastCheckedAt: Date | null;
}

/** A refreshed index or an unrelated source cannot renew a frozen birthday fact. */
export function birthdayReminderCheckedAt(
  person: BirthdayPerson,
  schaleCheckedAt: Date | null,
  external: ExternalBirthdayEvidence | undefined,
  now: Date,
): Date | null {
  if (!person.notificationEligible) return null;
  const source = person.birthdaySource;
  let checkedAt: Date | null;
  if (source?.source === "kivo") {
    if (
      !external ||
      external.status !== "confirmed" ||
      external.personKey !== person.key ||
      external.profileHash !== source.profileHash
    )
      return null;
    checkedAt = external.lastCheckedAt;
  } else {
    // SchaleDB still requires a reviewed original; Kivo identity is separate.
    if (person.originalEntryId === null) return null;
    checkedAt = schaleCheckedAt;
  }
  if (
    !checkedAt ||
    !Number.isFinite(checkedAt.getTime()) ||
    checkedAt > now ||
    checkedAt.getTime() + BIRTHDAY_SOURCE_MAX_AGE_MS <= now.getTime()
  )
    return null;
  return checkedAt;
}

@Injectable()
export class BaBirthdayDataAdapter extends BirthdayDataAdapter {
  readonly namespace = "schaledb";
  readonly enabled: boolean;
  private readonly supplement: BirthdaySupplement;
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(ENVIRONMENT) environment: Environment,
  ) {
    super();
    this.enabled = environment.birthdays?.enabled ?? false;
    this.jobs.register(
      BIRTHDAY_SYNC_KIND,
      (job, signal) => this.synchronize(job, signal),
      { retryDelayMs: BIRTHDAY_RETRY_MS },
    );
    this.supplement = new BirthdaySupplement(
      db,
      jobs,
      this.enabled,
      (tx) => this.publishCombined(tx),
      (tx) => this.lockCombined(tx),
    );
  }

  async renderReminderAvatars(snapshot: unknown, signal: AbortSignal) {
    if (!this.enabled) return null;
    return birthdayAvatarStrip(snapshot, signal);
  }

  scheduleSupplement(now = new Date()) {
    return this.supplement.schedule(now);
  }

  private async currentCatalog() {
    const combined = await this.db.birthdaySyncState.findUnique({
      where: { id: "combined" },
      include: { catalog: true },
    });
    return combined?.catalog
      ? combined
      : this.db.birthdaySyncState.findUnique({
          where: { id: "schaledb" },
          include: { catalog: true },
        });
  }

  async catalog(): Promise<BirthdayDataCatalog | null> {
    if (!this.enabled) return null;
    const state = await this.currentCatalog();
    if (!state?.catalog) return null;
    return {
      people: readBirthdayPeople(state.catalog.people).map((person) => ({
        key: person.key,
        name: person.name,
        aliases: [...person.aliases],
        month: person.month,
        day: person.day,
        avatarUrl:
          person.avatarUrl ??
          (person.originalEntryId !== null &&
          person.entryIds.includes(person.originalEntryId)
            ? `https://schaledb.com/images/student/icon/${person.originalEntryId}.webp`
            : null),
      })),
      lastCheckedAt: state.lastCheckedAt,
      updatedAt: state.catalog.createdAt,
    };
  }

  async schedule(manualActorId?: string, now = new Date()) {
    if (!this.enabled) {
      if (manualActorId) throw new ConflictException("生日数据接入尚未启用");
      return { queued: false };
    }
    return this.db.$transaction(async (tx) => {
      if (manualActorId)
        await assertNotificationAdministrator(tx, manualActorId);
      await this.jobs.lockScope(tx, "network", BIRTHDAY_SCOPE);
      const settings = await tx.birthdaySettings.findUnique({
        where: { id: "global" },
      });
      if (
        !manualActorId &&
        settings &&
        !settings.displayEnabled &&
        !settings.remindersEnabled
      )
        return { queued: false };
      await tx.birthdaySyncState.upsert({
        where: { id: "schaledb" },
        create: { id: "schaledb", nextCheckAt: now },
        update: {},
      });
      await tx.$queryRaw`SELECT id FROM birthday_sync_states WHERE id = 'schaledb' FOR UPDATE`;
      const state = await tx.birthdaySyncState.findUniqueOrThrow({
        where: { id: "schaledb" },
      });
      if (state.jobId) {
        const job = await tx.backgroundJob.findUnique({
          where: { id: state.jobId },
        });
        if (job && ["queued", "running"].includes(job.status))
          return { queued: false };
        if (job?.status === "failed" && job.availableAt > now)
          return { queued: false };
      }
      if (
        manualActorId &&
        state.lastAttemptAt &&
        now.getTime() - state.lastAttemptAt.getTime() < 60_000
      )
        throw new ConflictException("刚刚已检查生日资料，请稍后再试");
      if (!manualActorId && state.nextCheckAt > now) return { queued: false };
      const job = await this.jobs.enqueue(
        {
          kind: BIRTHDAY_SYNC_KIND,
          resourceId: randomUUID(),
          lane: "network",
          executionScope: BIRTHDAY_SCOPE,
          idempotencyKey: `birthday-sync:${state.id}:${now.toISOString()}`,
          payload: { manual: Boolean(manualActorId) },
        },
        tx,
      );
      await tx.birthdaySyncState.update({
        where: { id: state.id },
        data: {
          jobId: job.id,
          nextCheckAt: new Date(now.getTime() + BIRTHDAY_RETRY_MS),
        },
      });
      return { queued: true };
    });
  }

  /** Delete only unreferenced old catalogs; delivery audit references retain their catalog. */
  async cleanupCatalogs(now = new Date()) {
    if (!this.enabled) return;
    const cutoff = new Date(now.getTime() - 90 * 24 * HOUR);
    await this.db.$executeRaw`
      DELETE FROM birthday_catalogs c WHERE c.id IN (
        SELECT candidate.id FROM birthday_catalogs candidate
        WHERE candidate.created_at < ${cutoff}
          AND NOT EXISTS (SELECT 1 FROM birthday_sync_states s WHERE s.catalog_id = candidate.id)
          AND NOT EXISTS (SELECT 1 FROM birthday_reminder_occurrences o WHERE o.catalog_id = candidate.id)
        ORDER BY candidate.created_at, candidate.id LIMIT 20
        FOR UPDATE OF candidate SKIP LOCKED
      )`;
  }

  /** Every source writer takes this mutex before changing evidence or publishing. */
  private async lockCombined(tx: Prisma.TransactionClient) {
    await tx.birthdaySyncState.upsert({
      where: { id: "combined" },
      create: { id: "combined" },
      update: {},
    });
    await tx.$queryRaw`SELECT id FROM birthday_sync_states WHERE id = 'combined' FOR UPDATE`;
  }

  private async publishCombined(tx: Prisma.TransactionClient) {
    const [raw, current, entries, overrides] = await Promise.all([
      tx.birthdaySyncState.findUnique({
        where: { id: "schaledb" },
        include: { catalog: true },
      }),
      tx.birthdaySyncState.findUnique({
        where: { id: "combined" },
        include: { catalog: true },
      }),
      tx.birthdayExternalEntry.findMany({
        where: { source: "kivo" },
        orderBy: { entryId: "asc" },
        take: 2001,
      }),
      tx.birthdayNameOverride.findMany(),
    ]);
    const result = combineBirthdayCatalog(
      raw?.catalog ? readBirthdayPeople(raw.catalog.people) : [],
      entries,
      current?.catalog
        ? readBirthdayPeople(current.catalog.people)
        : raw?.catalog
          ? readBirthdayPeople(raw.catalog.people)
          : [],
    );
    const byId = new Map(entries.map((e) => [e.entryId, e]));
    const now = new Date();
    const added = result.identities.filter((r) => !byId.has(r.entryId));
    if (added.length)
      await tx.birthdayExternalEntry.createMany({
        data: added.map((row) => ({
          ...row,
          source: "kivo",
          listedAt: now,
          nextCheckAt: now,
        })),
      });
    for (const row of result.identities) {
      const old = byId.get(row.entryId);
      if (
        old &&
        (old.personKey !== row.personKey ||
          old.status !== row.status ||
          JSON.stringify(old.blockedKeys) !== JSON.stringify(row.blockedKeys) ||
          JSON.stringify(old.gameEntryIds) !== JSON.stringify(row.gameEntryIds))
      )
        await tx.birthdayExternalEntry.update({
          where: { source_entryId: { source: "kivo", entryId: row.entryId } },
          data: row,
        });
    }
    const byKey = new Map(overrides.map((row) => [row.personKey, row]));
    const people = readBirthdayPeople(
      result.people.map((person) => {
        const override = byKey.get(person.key);
        return override
          ? {
              ...person,
              name: override.name,
              aliases: [
                ...new Set([
                  ...person.aliases,
                  person.name,
                  ...override.aliases,
                ]),
              ]
                .filter((alias) => alias !== override.name)
                .sort(),
            }
          : person;
      }),
    );
    const contentHash = createHash("sha256")
      .update(JSON.stringify(people))
      .digest("hex");
    const counts = raw?.sourceCounts ?? {};
    const catalog = await tx.birthdayCatalog.upsert({
      where: { contentHash },
      update: {},
      create: {
        contentHash,
        people: people as unknown as Prisma.InputJsonValue,
        sourceCounts: counts as Prisma.InputJsonValue,
      },
    });
    await tx.birthdaySyncState.update({
      where: { id: "combined" },
      data: {
        catalogId: catalog.id,
        lastCheckedAt: raw?.lastCheckedAt ?? null,
        lastErrorCode: null,
        sourceCounts: counts as Prisma.InputJsonValue,
      },
    });
  }

  async synchronize(job: BackgroundJob, signal: AbortSignal) {
    if (!this.enabled) return;
    const settings = await this.db.birthdaySettings.findUnique({
      where: { id: "global" },
    });
    const manual = Boolean(
      job.payload &&
      typeof job.payload === "object" &&
      !Array.isArray(job.payload) &&
      job.payload.manual === true,
    );
    if (
      settings &&
      !settings.displayEnabled &&
      !settings.remindersEnabled &&
      !manual
    )
      return;
    const state = await this.db.birthdaySyncState.findUniqueOrThrow({
      where: { id: "schaledb" },
      include: { catalog: true },
    });
    if (state.jobId !== job.id) return;
    await this.db.$transaction(async (tx) => {
      await this.jobs.assertLease(tx, job);
      await tx.birthdaySyncState.update({
        where: { id: state.id },
        data: { lastAttemptAt: new Date() },
      });
    });
    try {
      const previous = state.catalog
        ? readBirthdayPeople(state.catalog.people)
        : [];
      const saved = await this.db.birthdayIdentity.findMany({
        orderBy: { entryId: "asc" },
      });
      const identities = saved.map((row) => {
        if (!isBirthdayIdentityStatus(row.status))
          throw new Error("birthday_invalid_persisted_identity");
        return {
          entryId: row.entryId,
          personKey: row.personKey,
          originalEntryId: row.originalEntryId,
          status: row.status,
        } satisfies BirthdayIdentity;
      });
      const { fetchBirthdayCatalog } = await import("./providers/schaledb.js");
      const result = await fetchBirthdayCatalog({
        signal,
        previousPeople: previous,
        identities,
        previousCounts: state.lastCheckedAt
          ? (state.sourceCounts as unknown as BirthdaySourceCounts)
          : undefined,
      });
      signal.throwIfAborted();
      await this.db.$transaction(async (tx) => {
        await this.jobs.assertLease(tx, job);
        await this.lockCombined(tx);
        await tx.$queryRaw`SELECT id FROM birthday_sync_states WHERE id = 'schaledb' FOR UPDATE`;
        const current = await tx.birthdaySyncState.findUniqueOrThrow({
          where: { id: state.id },
        });
        if (current.jobId !== job.id)
          throw new ConflictException("生日同步任务已变化");
        const overrides = await tx.birthdayNameOverride.findMany();
        const byKey = new Map(overrides.map((row) => [row.personKey, row]));
        const people = readBirthdayPeople(
          result.people.map((person) => {
            const override = byKey.get(person.key);
            return override
              ? {
                  ...person,
                  name: override.name,
                  aliases: [
                    ...new Set([
                      ...person.aliases,
                      person.name,
                      ...override.aliases,
                    ]),
                  ]
                    .filter((alias) => alias !== override.name)
                    .sort(),
                }
              : person;
          }),
        );
        const contentHash = createHash("sha256")
          .update(JSON.stringify(people))
          .digest("hex");
        const catalog = await tx.birthdayCatalog.upsert({
          where: { contentHash },
          update: {},
          create: {
            contentHash,
            people: people as unknown as Prisma.InputJsonValue,
            sourceCounts:
              result.sourceCounts as unknown as Prisma.InputJsonValue,
          },
        });
        const oldById = new Map(saved.map((row) => [row.entryId, row]));
        const added = result.identities.filter(
          (row) => !oldById.has(row.entryId),
        );
        if (added.length)
          await tx.birthdayIdentity.createMany({
            data: added,
            skipDuplicates: true,
          });
        for (const row of result.identities) {
          const old = oldById.get(row.entryId);
          if (
            old &&
            (old.personKey !== row.personKey ||
              old.originalEntryId !== row.originalEntryId ||
              old.status !== row.status)
          )
            await tx.birthdayIdentity.update({
              where: { entryId: row.entryId },
              data: row,
            });
        }
        const now = new Date();
        await tx.birthdaySyncState.update({
          where: { id: state.id },
          data: {
            catalogId: catalog.id,
            lastCheckedAt: now,
            nextCheckAt: nextBirthdaySync(now),
            lastErrorCode: null,
            sourceCounts:
              result.sourceCounts as unknown as Prisma.InputJsonValue,
          },
        });
        await this.publishCombined(tx);
      });
    } catch (error) {
      const code =
        error instanceof Error && /^birthday_[a-z_]+$/.test(error.message)
          ? error.message
          : "birthday_sync_failed";
      await this.db.$transaction(async (tx) => {
        await this.jobs.assertLease(tx, job);
        await tx.birthdaySyncState.updateMany({
          where: { id: state.id, jobId: job.id },
          data: {
            lastErrorCode: code,
            nextCheckAt: new Date(Date.now() + BIRTHDAY_RETRY_MS),
          },
        });
      });
      console.error(
        JSON.stringify({ event: "birthday_sync_failed", code, jobId: job.id }),
      );
      throw new Error(code, { cause: error });
    }
  }

  async reminderPublication(
    tx: Prisma.TransactionClient,
    targetDate: string,
    now: Date,
  ): Promise<BirthdayReminderPublication | null> {
    if (!this.enabled) return null;
    await tx.$queryRaw`SELECT id FROM birthday_sync_states WHERE id = 'combined' FOR SHARE`;
    let source = await tx.birthdaySyncState.findUnique({
      where: { id: "combined" },
      include: { catalog: true },
    });
    if (!source?.catalog) {
      await tx.$queryRaw`SELECT id FROM birthday_sync_states WHERE id = 'schaledb' FOR SHARE`;
      source = await tx.birthdaySyncState.findUnique({
        where: { id: "schaledb" },
        include: { catalog: true },
      });
    }
    if (!source?.catalog) return null;
    const candidates = readBirthdayPeople(source.catalog.people).filter(
      (person) =>
        person.notificationEligible &&
        person.month === Number(targetDate.slice(5, 7)) &&
        person.day === Number(targetDate.slice(8, 10)),
    );
    const kivoIds = candidates.flatMap((person) =>
      person.birthdaySource?.source === "kivo"
        ? [person.birthdaySource.entryId]
        : [],
    );
    const [schale, external] = await Promise.all([
      source.id === "schaledb"
        ? Promise.resolve(source)
        : tx.birthdaySyncState.findUnique({ where: { id: "schaledb" } }),
      kivoIds.length
        ? tx.birthdayExternalEntry.findMany({
            where: { source: "kivo", entryId: { in: kivoIds } },
            select: {
              entryId: true,
              personKey: true,
              status: true,
              profileHash: true,
              lastCheckedAt: true,
            },
          })
        : Promise.resolve([]),
    ]);
    const externalById = new Map(
      external.map((entry) => [entry.entryId, entry]),
    );
    const eligible = candidates.flatMap((person) => {
      const checkedAt = birthdayReminderCheckedAt(
        person,
        schale?.lastCheckedAt ?? null,
        person.birthdaySource?.source === "kivo"
          ? externalById.get(person.birthdaySource.entryId)
          : undefined,
        now,
      );
      return checkedAt ? [{ person, checkedAt }] : [];
    });
    const people = eligible
      .map(({ person }) => person)
      .map(({ key, name, month, day, originalEntryId, avatarUrl }) => ({
        key,
        name,
        month: month!,
        day: day!,
        originalEntryId,
        ...(avatarUrl && { avatarUrl }),
      }))
      .sort((a, b) => a.key.localeCompare(b.key));
    if (!people.length) return null;
    const checkedAt = new Date(
      Math.min(...eligible.map((entry) => entry.checkedAt.getTime())),
    );

    return {
      catalogId: source.catalog.id,
      catalogVersion: source.catalog.contentHash,
      checkedAt,
      validBefore: new Date(checkedAt.getTime() + BIRTHDAY_SOURCE_MAX_AGE_MS),
      people,
    };
  }
}
