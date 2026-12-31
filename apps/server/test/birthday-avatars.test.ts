import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { birthdayAvatarStrip } from "../src/birthdays/adapters/ba/birthday-avatars.js";

const signal = new AbortController().signal;
const student = { originalEntryId: 101 };
const kivo = {
  originalEntryId: null,
  avatarUrl: "https://static.kivo.wiki/images/students/test/avatar.png",
};
const digest = (...people: unknown[]) => ({
  kind: "birthday_digest",
  people,
  count: people.length,
});

test("birthday attachment contains exactly one tile per frozen name in order", async () => {
  const calls: string[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    calls.push(String(url));
    assert.equal(options?.redirect, "error");
    assert.equal(options?.credentials, "omit");
    const color = String(url).includes("schaledb") ? "#ff0000" : "#0000ff";
    const png = await sharp({
      create: { width: 30, height: 40, channels: 3, background: color },
    })
      .png()
      .toBuffer();
    return new Response(new Uint8Array(png), {
      headers: { "content-type": "image/png" },
    });
  };
  const output = await birthdayAvatarStrip(
    digest(student, kivo),
    signal,
    fetcher,
  );
  assert.ok(output);
  assert.deepEqual(calls, [
    "https://schaledb.com/images/student/icon/101.webp",
    kivo.avatarUrl,
  ]);
  const image = sharp(output);
  assert.equal((await image.metadata()).format, "jpeg");
  const { data, info } = await image
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 246);
  assert.equal(info.height, 120);
  assert.ok(data[0]! > 230 && data[2]! < 10);
  assert.ok(data[3 * 200]! < 10 && data[3 * 200 + 2]! > 230);
});

test("untrusted references, partial identities and oversized rows never cause a request", async () => {
  let requests = 0;
  const offline: typeof fetch = async () => {
    requests++;
    throw Error("unexpected");
  };
  const badUrls = [
    "https://localhost/file.png",
    "file:///tmp/file.png",
    "https://static.kivo.wiki/private/a.png",
    kivo.avatarUrl + "?token=hidden",
    kivo.avatarUrl + "#test",
    kivo.avatarUrl.replace("https://", "https://user@"),
    kivo.avatarUrl.replace("wiki/", "wiki.invalid/"),
    kivo.avatarUrl.replace(".png", ".svg"),
  ];
  for (const item of [
    null,
    {},
    digest(),
    digest(student, {}),
    digest({ originalEntryId: "101" }),
    digest({ originalEntryId: -1 }),
    digest(student, student, student, student, student),
    { ...digest(student), kind: "work_digest" },
    { ...digest(student), count: 2 },
    ...badUrls.map((avatarUrl) => digest({ ...kivo, avatarUrl })),
  ]) {
    assert.equal(await birthdayAvatarStrip(item, signal, offline), null);
  }
  assert.equal(
    await birthdayAvatarStrip(digest(student), AbortSignal.abort(), offline),
    null,
  );
  assert.equal(requests, 0);
});

test("missing, corrupt, oversized or inconsistent image data falls back to the complete text", async () => {
  const headers = { "content-type": "image/png" };
  for (const response of [
    new Response(null, {
      status: 302,
      headers: { location: "http://127.0.0.1" },
    }),
    new Response("missing", { status: 404 }),
    new Response("<svg></svg>", { headers }),
    new Response("small", {
      headers: { ...headers, "content-length": "9000000" },
    }),
    new Response(new Uint8Array(512 * 1024 + 1), { headers }),
    new Response(Uint8Array.of(0x89, 0x50, 0x4e, 0x47), { headers }),
    new Response("x", { headers: { "content-type": "text/plain" } }),
  ]) {
    assert.equal(
      await birthdayAvatarStrip(digest(student), signal, async () => response),
      null,
    );
  }
  const large = await sharp({
    create: { width: 2001, height: 2000, channels: 3, background: "#fff" },
  })
    .png()
    .toBuffer();
  assert.equal(
    await birthdayAvatarStrip(
      digest(student),
      signal,
      async () => new Response(new Uint8Array(large), { headers }),
    ),
    null,
  );
  assert.equal(
    await birthdayAvatarStrip(digest(student, kivo), signal, async () => {
      throw Error("offline");
    }),
    null,
  );
});
