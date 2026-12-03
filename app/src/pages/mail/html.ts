// Makes the HTML of a received message safe to show. Two layers: DOMPurify removes
// scripts, forms and anything else active, and the result is shown in a sandboxed
// frame whose own content policy allows no scripts and, until asked, no remote files.

import createDOMPurify from "dompurify";
import { type Attachment, blobUrl } from "./api";

const INLINE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
// Relative addresses in a message resolve here, never to this app.
const NOWHERE = "https://invalid.invalid";

export interface SafeHtml {
  /** The whole document for the frame's srcdoc. */
  doc: string;
  /** True when the message refers to remote pictures, which stay blocked until `showImages`. */
  remote: boolean;
}

export function safeHtml(html: string, attachments: Attachment[], showImages: boolean): SafeHtml {
  const purify = createDOMPurify(window);
  const inline: string[] = [];
  let remote = false;

  purify.addHook("afterSanitizeAttributes", (node) => {
    if (!(node instanceof Element)) return;
    if (node.tagName === "A") {
      const href = node.getAttribute("href") ?? "";
      if (/^(https?:|mailto:)/i.test(href)) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer nofollow");
      } else node.removeAttribute("href");
    }
    for (const name of ["background", "poster", "srcset", "ping"]) node.removeAttribute(name);
    const src = node.getAttribute("src");
    if (src === null) return;
    const cid = src.match(/^cid:(.+)$/i)?.[1];
    const part = cid ? attachments.find((a) => a.cid && a.cid.replace(/^<|>$/g, "") === cid && INLINE_TYPES.includes(a.type)) : undefined;
    if (node.tagName !== "IMG") node.removeAttribute("src");
    else if (part) {
      // Filled in after the sweep below, which would otherwise rewrite this app's own address.
      node.setAttribute("src", `cid-part:${inline.length}`);
      inline.push(location.origin + blobUrl(part, true));
    } else if (/^data:image\/(png|jpeg|gif|webp);/i.test(src)) return;
    else if (/^https?:\/\//i.test(src)) {
      remote = true;
      // Held back here as well as by the frame's policy, so a blocked picture is not even asked for.
      if (!showImages) node.removeAttribute("src");
    }
    else node.removeAttribute("src");
  });

  let clean = purify.sanitize(html, {
    FORCE_BODY: true,
    FORBID_TAGS: ["form", "input", "button", "select", "textarea", "option", "iframe", "frame", "object", "embed", "link", "meta", "base", "svg", "math", "audio", "video", "source", "track", "dialog"],
    FORBID_ATTR: ["action", "formaction", "srcset", "ping", "autofocus", "contenteditable"],
    ALLOW_DATA_ATTR: false,
  });
  // Nothing in a message may point at this app, where the reader's session would go along.
  const host = location.host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  clean = clean.replace(new RegExp(`//${host}`, "gi"), "//invalid.invalid");
  clean = clean.replace(/cid-part:(\d+)/g, (_m, i) => inline[Number(i)] ?? "");
  if (/url\(\s*['"]?\s*(https?:)?\/\//i.test(clean)) remote = true;

  const images = `data: ${location.origin}/api/mail/blob/${showImages ? " http: https:" : ""}`;
  const policy = `default-src 'none'; style-src 'unsafe-inline'; img-src ${images}; form-action 'none'`;
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><base href="${NOWHERE}/" target="_blank"><meta name="color-scheme" content="light"><style>html{overflow-x:auto;overflow-y:hidden}body{margin:0;padding:12px;background:#fff;color:#1c1c1c;font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}pre{white-space:pre-wrap}blockquote{margin:0 0 0 .5em;padding-left:.75em;border-left:2px solid #d4d4d4;color:#525252}a{color:#1d4ed8}</style></head><body>${clean}</body></html>`;
  return { doc, remote };
}
