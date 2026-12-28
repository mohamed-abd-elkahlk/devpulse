import DOMPurify from "dompurify";
import { marked } from "marked";

/**
 * Markdown rendering (Step 7m): `marked` (GFM) converts to HTML, then
 * DOMPurify sanitizes with the HTML profile — script/style/iframe and event
 * handlers are stripped, `javascript:` hrefs are dropped. This is the sole
 * dangerouslySetInnerHTML source in web; never feed it unsanitized HTML.
 */
marked.setOptions({ gfm: true, breaks: true });

export function renderMarkdown(md: string): string {
  const raw = marked.parse(md, { async: false }) as string;
  const clean = DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "iframe", "form", "button"],
    FORBID_ATTR: ["style"],
    // Links/images only to http(s), mailto, or root-relative targets.
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|\/)/i,
  });
  // DOMPurify (3.x) strips the `type` attribute from <input> and permits
  // data: image URIs despite the regexp above. Restore checkbox semantics
  // for the exact sanitized forms, and drop data: images wholesale.
  return clean
    .replace(/<input checked="" disabled="">/g, '<input type="checkbox" checked disabled>')
    .replace(/<input disabled="">/g, '<input type="checkbox" disabled>')
    .replace(/<img[^>]*\bsrc="data:[^"]*"[^>]*>/g, "");
}
