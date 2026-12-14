import { describe, expect, it } from "vitest";
import {
  applyPaginatedDeletion,
  mergeUniqueByKey,
  planHistorySearchSubmit,
  submitSafely,
} from "./pagination";

describe("mergeUniqueByKey", () => {
  it("appends new items while deduplicating overlapping page items and preserving order", () => {
    const page1 = [
      { id: 101, body: "First" },
      { id: 102, body: "Second" },
      { id: 103, body: "Third" },
    ];
    const overlappingPage2 = [
      { id: 102, body: "Second updated" },
      { id: 103, body: "Third updated" },
      { id: 104, body: "Fourth" },
      { id: 105, body: "Fifth" },
    ];

    const merged = mergeUniqueByKey(page1, overlappingPage2, item => item.id);

    expect(merged.map(item => item.id)).toEqual([101, 102, 103, 104, 105]);
    // Keeps existing item metadata when duplicate arrives from overlapping offset
    expect(merged[1]?.body).toBe("Second");
  });

  it("deduplicates string keys cleanly across feed pages", () => {
    const firstBatch = [{ publicId: "vid-1" }, { publicId: "vid-2" }];
    const secondBatch = [{ publicId: "vid-2" }, { publicId: "vid-3" }];

    const merged = mergeUniqueByKey(firstBatch, secondBatch, v => v.publicId);

    expect(merged).toEqual([
      { publicId: "vid-1" },
      { publicId: "vid-2" },
      { publicId: "vid-3" },
    ]);
  });
});

describe("submitSafely", () => {
  it("returns true when the async submission resolves", async () => {
    const result = await submitSafely(async () => ({ id: 42 }));
    expect(result).toBe(true);
  });

  it("catches rejected submissions and returns false without throwing unhandled rejections", async () => {
    let unhandledCount = 0;
    const onUnhandled = () => {
      unhandledCount += 1;
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const result = await submitSafely(async () => {
        throw new Error("Comment submission failed");
      });

      // Allow microtask queue to settle
      await new Promise(resolve => setTimeout(resolve, 10));

      expect(result).toBe(false);
      expect(unhandledCount).toBe(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("planHistorySearchSubmit", () => {
  it("does not clear displayed entries when re-submitting the same search term at offset 0", () => {
    const plan = planHistorySearchSubmit("typescript", 0, "  typescript ");
    expect(plan).toEqual({
      nextSearch: "typescript",
      nextOffset: 0,
      shouldResetEntries: false,
      shouldRefetch: true,
    });
  });

  it("resets entries and offset when submitting a different search term", () => {
    const plan = planHistorySearchSubmit("typescript", 15, "drizzle");
    expect(plan).toEqual({
      nextSearch: "drizzle",
      nextOffset: 0,
      shouldResetEntries: true,
      shouldRefetch: false,
    });
  });

  it("resets offset to 0 without blanking entries when re-submitting the same filter from page 2+", () => {
    const plan = planHistorySearchSubmit("typescript", 15, "typescript");
    expect(plan).toEqual({
      nextSearch: "typescript",
      nextOffset: 0,
      shouldResetEntries: false,
      shouldRefetch: false,
    });
  });
});

describe("applyPaginatedDeletion", () => {
  it("filters deleted item and requests cache reset when deleting after multiple pages are loaded", () => {
    const pageItems = Array.from({ length: 24 }, (_, idx) => ({
      video: { publicId: `vid-${idx + 1}` },
    }));

    const next = applyPaginatedDeletion(
      pageItems,
      30,
      12,
      "vid-5",
      (item) => item.video.publicId
    );

    expect(next.items).toHaveLength(23);
    expect(next.items.map((i) => i.video.publicId)).not.toContain("vid-5");
    expect(next.totalCount).toBe(29);
    expect(next.nextOffsetState).toBe(0);
    expect(next.resetCachedPages).toBe(true);
  });

  it("keeps pagination at offset 0 without full cache reset when deleting on first page", () => {
    const pageItems = [{ publicId: "a" }, { publicId: "b" }];
    const next = applyPaginatedDeletion(pageItems, 2, 0, "a", (item) => item.publicId);

    expect(next.items).toEqual([{ publicId: "b" }]);
    expect(next.totalCount).toBe(1);
    expect(next.nextOffsetState).toBe(0);
    expect(next.resetCachedPages).toBe(false);
  });
});
