import { expect, test } from "vitest";
import { actionLabel, workEventTitle } from "./work-actions";

test("legacy event details fall back to a readable action and never echo unknown input", () => {
  expect(
    actionLabel({
      action: "stage_started",
      detail: "legacy" as unknown as object,
    }),
  ).toBe("开始制作");
  expect(
    actionLabel({ action: "stage_submitted", detail: { stage: "secret" } }),
  ).toBe("提交阶段");
});
test("material changes identify only valid page numbers by default", () => {
  const event = {
    action: "typeset_version_uploaded",
    detail: { affectedPageNumbers: [3, 2, 1, 2, 0, -7, 1.5, "secret"] },
  } as unknown as Parameters<typeof workEventTitle>[0];
  expect(workEventTitle(event, new Map())).toBe("上传成图版本 · 第 1–3 页");
});

test("a personal hand-in names the outstanding work as a whole", () => {
  const partial = {
    action: "stage_submitted",
    detail: { stage: "typeset", pageIds: ["two", "three"] },
    fromWorkflowStatus: "typesetting",
    toWorkflowStatus: "typesetting",
  } as unknown as Parameters<typeof workEventTitle>[0];
  expect(
    workEventTitle(
      partial,
      new Map([
        ["two", 2],
        ["three", 3],
      ]),
    ),
  ).toBe("提交嵌字 · 第 2、3 页 · 全作未交齐");
});
