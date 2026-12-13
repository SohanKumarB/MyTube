import { describe, expect, it } from "vitest";
import { mergeUniqueByKey, submitSafely } from "./pagination";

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
