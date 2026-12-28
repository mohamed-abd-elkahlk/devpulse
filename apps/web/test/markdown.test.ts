import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/lib/markdown.js";

describe("renderMarkdown (marked + DOMPurify)", () => {
  it("strips script/unsafe HTML from user content", () => {
    const html = renderMarkdown('<script>alert(1)</script> and <b>bold?</b>');
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert(1)");
  });

  it("renders headings, bold, code, tasks and safe links", () => {
    const html = renderMarkdown("## Title\n\nSome **bold** and `code`.\n\n- [x] done task\n- [ ] open task\n\n[site](https://example.com)");
    expect(html).toContain("<h2");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("checked");
    expect(html).toContain('href="https://example.com"');
  });

  it("drops unsafe link/image protocols", () => {
    const html = renderMarkdown("[click](javascript:alert(1)) ![x](data:text/html;base64,AAAA)");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
  });

  it("allows root-relative image embeds (attachment URLs)", () => {
    const html = renderMarkdown("![shot](/api/v1/attachments/abc/download)");
    expect(html).toContain('src="/api/v1/attachments/abc/download"');
  });
});
