import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { uploadTypesetFiles } from "./typeset-upload-transfer";
import { TypesetCollaborationPanel } from "./TypesetCollaborationPanel";
import { File as NodeFile } from "node:buffer";
import { zipSync } from "fflate";
vi.mock("../account/account-context", () => ({
  useAccount: () => ({ id: "a" }),
}));
vi.mock("./typeset-upload-transfer", () => ({ uploadTypesetFiles: vi.fn() }));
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
      static createObjectURL = vi.fn(() => "blob:fixture");
      static revokeObjectURL = vi.fn();
    },
  );
  vi.mocked(uploadTypesetFiles).mockImplementation(
    async (files) =>
      ({
        id: "session",
        status: "previewed",
        files: files.map((file) => ({
          images: [
            {
              id: `i${Number(file.name.match(/-(\d+)/)?.[1])}`,
              sourceName: file.name,
            },
          ],
        })),
      }) as never,
  );
});
const state = {
  revision: 5,
  editorEpoch: 2,
  workflowStatus: "typesetting",
  handoffReady: true,
  participants: [
    { id: "pa", userId: "a", user: { displayName: "甲" } },
    { id: "pb", userId: "b", user: { displayName: "乙" } },
  ],
  pages: [
    { id: "p1", orderIndex: 0, assignment: { participantId: "pa" } },
    { id: "p2", orderIndex: 1, assignment: { participantId: "pa" } },
    { id: "p3", orderIndex: 2, assignment: { participantId: "pb" } },
  ],
  drafts: [
    {
      id: "d1",
      workImageId: "p1",
      participantId: "pa",
      position: "page",
      sourceName: "1.png",
      revision: 1,
      submittedRevision: null,
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
function mount(
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  }),
) {
  return render(
    <QueryClientProvider client={client}>
      <TypesetCollaborationPanel workId="work" actorId="a" workRevision={5} />
    </QueryClientProvider>,
  );
}

test("previews current-work files, ignores other owners and saves only explicit own mappings without submitting", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/preview-session"))
        return Response.json({
          sessionId: "session",
          expectedRevision: 5,
          images: [
            { id: "i2", sourceName: "10-002.png", suggestedWorkImageId: "p2" },
            { id: "i3", sourceName: "10-003.png", suggestedWorkImageId: "p3" },
          ],
        });
      if (url.endsWith("/apply")) return Response.json({ revision: 6 });
      if (url.includes("/url"))
        return Response.json({ url: "/api/fixture.png" });
      return Response.json(state);
    }),
  );
  mount();
  expect(await screen.findByText("本人缺页：2")).toBeTruthy();
  expect(
    (
      screen.getByRole("button", {
        name: "提交本人全部成图",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("上传成图或 ZIP"), {
    target: {
      files: [
        new File(
          [
            zipSync({
              "10-002.png": new Uint8Array([1, 2, 3]),
              "10-003.png": new Uint8Array([1, 2, 3]),
            }) as BlobPart,
          ],
          "10_成图.zip",
          { type: "application/zip" },
        ),
      ],
    },
  });
  expect(
    await screen.findByRole("heading", { name: "确认保存映射" }),
  ).toBeTruthy();
  expect(screen.getByText("该文件将被忽略，不覆盖他人页")).toBeTruthy();
  expect(uploadTypesetFiles).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存本批草稿" }));
  await waitFor(() =>
    expect(calls.some((c) => c.url.endsWith("/apply"))).toBe(true),
  );
  expect(calls.some((c) => c.url.endsWith("/preview"))).toBe(false);
  const binding = calls.find((c) => c.url.endsWith("/preview-session"))!;
  expect(JSON.parse(String(binding.init?.body))).toMatchObject({
    sessionId: "session",
    expectedRevision: 5,
  });
  const apply = calls.find((c) => c.url.endsWith("/apply"))!;
  expect(JSON.parse(String(apply.init?.body)).mappings).toEqual([
    { imageId: "i2", workImageId: "p2", position: "page" },
  ]);
  expect(new Headers(apply.init?.headers).get("X-Comiku-Request")).toBe("1");
  expect(calls.some((c) => c.url.includes("/stages/submit"))).toBe(false);
  expect(
    vi.mocked(uploadTypesetFiles).mock.calls[0][0].map((file) => file.name),
  ).toEqual(["10-002.png"]);
});

test("replays a committed multi-page apply after a lost response without uploading, verifying or binding again", async () => {
  let bound = 0;
  const applies: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/preview-session")) {
        bound++;
        return applies.length
          ? Response.json(
              { message: "上传预览已采用，请先核对保存结果" },
              { status: 409 },
            )
          : Response.json({
              sessionId: "session",
              expectedRevision: 5,
              images: [],
            });
      }
      if (url.endsWith("/apply")) {
        applies.push(JSON.parse(String(init?.body)));
        // The first request committed; only its transport receipt was lost.
        return applies.length === 1
          ? new Response("<!DOCTYPE html>Gateway timeout", { status: 504 })
          : Response.json({ revision: 6, savedDraftIds: ["adopted"] });
      }
      return Response.json(
        url.includes("/url") ? { url: "/api/fixture.png" } : state,
      );
    }),
  );
  mount();
  const input = await screen.findByLabelText("上传成图或 ZIP");
  fireEvent.change(input, {
    target: { files: [new File(["png"], "21-002.png", { type: "image/png" })] },
  });
  await screen.findByRole("heading", { name: "确认保存映射" });
  fireEvent.click(screen.getByRole("button", { name: "保存本批草稿" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "服务器响应超时",
  );
  fireEvent.click(screen.getByRole("button", { name: "保存本批草稿" }));
  await screen.findByText("成图草稿已保存");
  expect(uploadTypesetFiles).toHaveBeenCalledOnce();
  expect(bound).toBe(1);
  expect(applies).toHaveLength(2);
  expect(applies[1]).toEqual(applies[0]);
});

test("published output remains viewable with no upload or self-submission mutations", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("/url")
          ? { url: "/api/fixture.png" }
          : { ...state, workflowStatus: "published" },
      ),
    ),
  );
  mount();
  await screen.findByText("本人缺页：2");
  expect(screen.queryByLabelText("上传成图或 ZIP")).toBeNull();
  expect(screen.queryByRole("button", { name: "提交本人全部成图" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "第 1 页成图" }));
  expect(
    await screen.findByRole("region", { name: "原图成图对比" }),
  ).toBeTruthy();
  expect(screen.queryByLabelText("替换当前成图")).toBeNull();
});

test("keeps the own-page upload entry discoverable before handoff starts", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("/url")
          ? { url: "/api/fixture.png" }
          : {
              ...state,
              workflowStatus: "pending_typeset",
              handoffReady: false,
            },
      ),
    ),
  );
  mount();
  const picker = await screen.findByLabelText("上传成图或 ZIP");
  expect((picker as HTMLInputElement).disabled).toBe(true);
  expect(
    screen.getByText("先下载交接包并开始嵌字，再上传本人认领页的成图。"),
  ).toBeTruthy();
  expect(screen.getByText("本人认领：第 1、2 页")).toBeTruthy();
});

test("retains local mapping after failed uploads and retries the same selected file on save", async () => {
  vi.mocked(uploadTypesetFiles).mockRejectedValueOnce(
    new Error("21-002.png：上传失败（HTTP 502）"),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.endsWith("/preview-session")
          ? {
              sessionId: "session",
              expectedRevision: 5,
              images: [
                {
                  id: "i2",
                  sourceName: "21-002.png",
                  suggestedWorkImageId: "p2",
                },
              ],
            }
          : url.includes("/url")
            ? { url: "/api/fixture.png" }
            : state,
      ),
    ),
  );
  mount();
  const input = await screen.findByLabelText("上传成图或 ZIP");
  const files = [new File(["png"], "21-002.png", { type: "image/png" })];
  fireEvent.change(input, { target: { files } });
  await screen.findByRole("heading", { name: "确认保存映射" });
  fireEvent.click(screen.getByRole("button", { name: "保存本批草稿" }));
  const alert = await screen.findByText(/HTTP 502/);
  expect(alert.textContent).toContain("HTTP 502");
  const firstPage = screen.getByRole("button", { name: "第 1 页成图" });
  expect(
    alert.compareDocumentPosition(firstPage) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "保存本批草稿" }));
  await screen.findByText("成图草稿已保存");
  expect(vi.mocked(uploadTypesetFiles).mock.calls[1][0][0]).toBe(files[0]);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("observes cached thumbnails too so a stale signed URL refreshes on remount", async () => {
  const callbacks: IntersectionObserverCallback[] = [];
  const targets: Element[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        callbacks.push(callback);
      }
      observe(target: Element) {
        targets.push(target);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const fetcher = vi.fn(async (url: string) =>
    Response.json(url.includes("/url") ? { url: "/api/fresh.png" } : state),
  );
  vi.stubGlobal("fetch", fetcher);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    [
      "typeset-collaboration-image",
      "/api/works/work/typeset/collaboration/drafts/d1/url?variant=thumbnail",
      1,
      "a",
    ],
    { url: "/api/expired.png", status: "ready", expiresInSeconds: 120 },
    { updatedAt: Date.now() - 180000 },
  );
  mount(client);
  const image = await screen.findByRole("img", { name: "第 1 页成图" });
  expect(image.getAttribute("src")).toBe("/api/expired.png");
  await waitFor(() =>
    expect(targets.some((target) => target.contains(image))).toBe(true),
  );
  act(() => {
    for (const callback of callbacks)
      callback(
        targets
          .filter((target) => target.contains(image))
          .map(
            (target) =>
              ({ target, isIntersecting: true }) as IntersectionObserverEntry,
          ),
        {} as IntersectionObserver,
      );
  });
  await waitFor(() => expect(image.getAttribute("src")).toBe("/api/fresh.png"));
  expect(
    fetcher.mock.calls.some(([url]) => url.includes("/drafts/d1/url")),
  ).toBe(true);
});

test("only pending drafts allow another submission and the page gaps are visible", async () => {
  const submitted = { ...state.drafts[0], submittedRevision: 1 };
  const fixture = {
    ...state,
    pages: [...state.pages, { id: "p4", orderIndex: 3, assignment: null }],
    drafts: [submitted, { ...submitted, workImageId: "p2", id: "d2" }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("/url")
          ? { url: "/api/fixture.png", status: "ready", expiresInSeconds: 300 }
          : fixture,
      ),
    ),
  );
  mount();
  expect(
    (
      (await screen.findByRole("button", {
        name: "本人已交齐",
      })) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(screen.getByText(/全作缺图 2 页.*未分配 1 页/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "取消本人提交" })).toBeTruthy();
});
test("a failed derivative still offers the original and its viewer", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("/url")
          ? {
              url: "/api/fallback.png",
              status: "failed",
              expiresInSeconds: 300,
            }
          : state,
      ),
    ),
  );
  mount();
  const image = await screen.findByRole("img", { name: "第 1 页成图" });
  expect(image.getAttribute("src")).toBe("/api/fallback.png");
  expect(image.closest("button")).toBeTruthy();
});
test("queued thumbnails poll to ready, and a broken link retries without opening the viewer", async () => {
  let hits = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        !url.includes("/url")
          ? state
          : ++hits === 1
            ? { url: null, status: "queued", expiresInSeconds: 0 }
            : {
                url: "/api/preview" + hits + ".png",
                status: "ready",
                expiresInSeconds: 300,
              },
      ),
    ),
  );
  mount();
  expect(await screen.findByText("生成缩略图中…")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /重试.*第 1 页成图/ }),
  ).toBeNull();
  expect(screen.queryByRole("img")).toBeNull();
  const picture = await screen.findByRole(
    "img",
    { name: "第 1 页成图" },
    { timeout: 3500 },
  );
  expect(picture.getAttribute("src")).toBe("/api/preview2.png");
  fireEvent.error(picture);
  fireEvent.click(
    await screen.findByRole("button", { name: /重试.*第 1 页成图/ }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("img", { name: "第 1 页成图" }).getAttribute("src"),
    ).toBe("/api/preview3.png"),
  );
  expect(screen.queryByRole("region", { name: "原图成图对比" })).toBeNull();
});

test("summarises long contiguous assignments and distinguishes work-wide gaps", async () => {
  const pages = Array.from({ length: 101 }, (_, i) => ({
    id: `p${i + 1}`,
    orderIndex: i,
    assignment: { participantId: "pa" },
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      Response.json(
        url.includes("/url")
          ? { url: "/api/fixture.png" }
          : { ...state, pages },
      ),
    ),
  );
  mount();
  expect(await screen.findByText("本人认领：第 1–101 页")).toBeTruthy();
  expect(screen.getByText("本人缺页：2–101")).toBeTruthy();
});
