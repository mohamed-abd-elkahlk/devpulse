import { describe, expect, it } from "vitest";
import { formatBytes } from "../src/lib/api.js";

describe("formatBytes", () => {
  it("formats bytes, KiB and MiB readably", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1 KiB");
    expect(formatBytes(1536)).toBe("1.5 KiB");
    expect(formatBytes(10485760)).toBe("10 MiB");
  });
});
