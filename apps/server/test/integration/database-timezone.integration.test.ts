import "reflect-metadata";
import assert from "node:assert/strict";
import test from "node:test";
import {
  loadRootEnvironment,
  parseEnvironment,
} from "../../src/config/environment.js";
import { PrismaService } from "../../src/database/prisma.service.js";
loadRootEnvironment();

test("each pooled session reads the same instant even with a non-UTC startup timezone", async () => {
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw || !new URL(raw).pathname.endsWith("_test"))
    throw new Error("Disposable database required");
  const url = new URL(raw);
  url.searchParams.set(
    "options",
    "-c statement_timeout=12345 -c TimeZone=Asia/Shanghai",
  );
  const db = new PrismaService(
    parseEnvironment({ NODE_ENV: "test", DATABASE_URL: url.toString() }),
  );
  try {
    const results = await Promise.all(
      Array.from(
        { length: 5 },
        () =>
          db.$queryRaw<
            Array<{ zone: string; instant: Date; timeout: string }>
          >`select current_setting('TimeZone') as zone, current_setting('statement_timeout') as timeout, timestamptz '2026-11-30T23:30:00Z' as instant`,
      ),
    );
    for (const [row] of results) {
      assert.equal(row.instant.toISOString(), "2026-11-30T23:30:00.000Z");
      assert.equal(row.zone, "UTC");
      assert.equal(row.timeout, "12345ms");
    }
  } finally {
    await db.$disconnect();
  }
});
