import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { File as NodeFile } from "node:buffer";
import { checkTypesetCapacity } from "./typeset-limits";
import { zipSync } from "fflate";
import {
  prepareLocalTypesetImages,
  releaseLocalTypesetImages,
} from "./typeset-local-files";
beforeEach(() => {
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({
      width: 640,
      height: 960,
      close: vi.fn(),
    })),
  );
  vi.stubGlobal("File", NodeFile);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:local-preview");
      static revokeObjectURL = vi.fn();
    },
  );
});
afterEach(() => vi.unstubAllGlobals());
function zip(entries: Record<string, Uint8Array>) {
  return new File([zipSync(entries) as BlobPart], "21_成图.zip");
}

test("expands local images in archive order, preserves only naming hints and never contacts storage", async () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  const rows = await prepareLocalTypesetImages([
    zip({
      "pages/a.png": new Uint8Array([1]),
      "pages/21-002.png": new Uint8Array([2]),
      "notes.txt": new Uint8Array([3]),
    }),
  ]);
  expect(
    rows.map((row) => ({
      name: row.sourceName,
      target: row.target,
      page: row.pageNumber,
    })),
  ).toEqual([
    { name: "a.png", target: "21", page: null },
    { name: "21-002.png", target: "21", page: 2 },
  ]);
  expect(rows[0].uploadFileId).toBe(rows[1].uploadFileId);
  expect(rows.every((row) => row.localUrl === "blob:local-preview")).toBe(true);
  expect(rows.every((row) => row.width === 640 && row.height === 960)).toBe(
    true,
  );
  expect(network).not.toHaveBeenCalled();
  releaseLocalTypesetImages(rows);
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});
test.each([
  "../a.png",
  "/a.png",
  "C:/a.png",
  "one/two/three/a.png",
  "nested.zip",
])("rejects unsafe or nested archive entry %s", async (name) => {
  await expect(
    prepareLocalTypesetImages([zip({ [name]: new Uint8Array([1]) })]),
  ).rejects.toThrow(/路径|目录|嵌套/);
});
test("enforces the actual decompressed limit even when the ZIP advertises a tiny image", async () => {
  const bytes = zipSync({ "huge.png": new Uint8Array(26 * 1024 * 1024) });
  new DataView(bytes.buffer).setUint32(22, 1, true);
  await expect(
    prepareLocalTypesetImages([new File([bytes as BlobPart], "21.zip")]),
  ).rejects.toThrow(/解压后/);
});
test("releases prior preview objects when a later input fails, and stops an aborted selection", async () => {
  await expect(
    prepareLocalTypesetImages([
      new File(["x"], "21-001.png"),
      new File(["x"], "bad.exe"),
    ]),
  ).rejects.toThrow("不支持的文件格式");
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  const controller = new AbortController();
  controller.abort();
  await expect(
    prepareLocalTypesetImages([zip({ "a.png": new Uint8Array([1]) })], {
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: "AbortError" });
});

test("counts image pages separately from archive metadata and bounds both", async () => {
  function book(n: number, ext = "png") {
    return zip({
      "notes.txt": new Uint8Array([1]),
      "__MACOSX/._1.png": new Uint8Array([1]),
      ...Object.fromEntries(
        Array.from({ length: n }, (_, i) => [
          String(i) + "." + ext,
          new Uint8Array([1]),
        ]),
      ),
    });
  }
  const images = await prepareLocalTypesetImages([book(1000)]);
  expect(images).toHaveLength(1000);
  releaseLocalTypesetImages(images);
  await expect(prepareLocalTypesetImages([book(1001)])).rejects.toThrow(/数量/);
  await expect(prepareLocalTypesetImages([book(2100, "txt")])).rejects.toThrow(
    /条目/,
  );
});

test.each([
  [30, 20],
  [100, 5],
])("accepts %i pages of %i MiB before uploading", async (count, mib) => {
  const files = Array.from({ length: count }, (_, i) => {
    const file = new File(["x"], `39-${i + 1}.png`);
    Object.defineProperty(file, "size", { value: mib * 1024 ** 2 });
    return file;
  });
  const rows = await prepareLocalTypesetImages(files);
  expect(rows).toHaveLength(count);
  releaseLocalTypesetImages(rows);
});

test("counts retained pages and supplements but subtracts each replaced image", () => {
  const existing = [
    { id: "first", workImageId: "page", size: 20 },
    { id: "extra", workImageId: null, size: 5 },
    { id: "other", workImageId: "other-page", size: 1024 ** 3 - 25 },
  ];
  checkTypesetCapacity(existing, [
    { workImageId: "page", size: 20 },
    { draftId: "extra", size: 5 },
  ]);
  expect(() =>
    checkTypesetCapacity(existing, [{ workImageId: "page", size: 21 }]),
  ).toThrow(/1 GiB/);
  expect(() => checkTypesetCapacity(existing, [{ size: 1 }])).toThrow(/1 GiB/);
});
