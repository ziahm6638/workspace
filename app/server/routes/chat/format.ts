// Text in and out of Matrix messages.
//
//   toHtml(text)        what a person typed, as the small HTML subset sent in `formatted_body`
//   plainToHtml(text)   a plain body, escaped, with links made clickable
//   sanitise(html)      someone else's `formatted_body`, cut down to tags this app writes itself
//
// Everything the browser is given as HTML comes out of this file. No tag or
// attribute is ever copied from the input: allowed tags are written out again
// from scratch, and all other text is escaped.

const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (text: string) => text.replace(/[&<>"']/g, (ch) => escapes[ch]!);

const link = (href: string, label: string) => `<a href="${href}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`;

// A web address, ending before trailing punctuation.
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}]/g;

function linkify(raw: string): string {
  let out = "";
  let at = 0;
  for (const match of raw.matchAll(URL_IN_TEXT)) {
    out += esc(raw.slice(at, match.index)) + link(esc(match[0]), esc(match[0]));
    at = match.index + match[0].length;
  }
  return out + esc(raw.slice(at));
}

export const plainToHtml = (text: string) => linkify(text).replace(/\n/g, "<br>");

/** Bold, italic, strikethrough, inline code and links on one line. Sets `rich.yes` when it changed anything but links. */
function inline(raw: string, rich: { yes: boolean }): string {
  return raw
    .split(/(`[^`\n]+`)/)
    .map((part) => {
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
        rich.yes = true;
        return `<code>${esc(part.slice(1, -1))}</code>`;
      }
      // Links are set aside first so their underscores and stars are left alone.
      const held: string[] = [];
      const text = part.replace(URL_IN_TEXT, (url) => `\u0000${held.push(url) - 1}\u0000`);
      const mark = (tag: string) => (_all: string, before: string, inner: string) => {
        rich.yes = true;
        return `${before}<${tag}>${inner}</${tag}>`;
      };
      return esc(text)
        .replace(/()\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*/g, mark("strong"))
        .replace(/()~~([^\s~](?:[^~\n]*[^\s~])?)~~/g, mark("del"))
        .replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])/g, mark("em"))
        .replace(/(^|[^\w])_([^\s_](?:[^_\n]*[^\s_])?)_(?!\w)/g, mark("em"))
        .replace(/\u0000(\d+)\u0000/g, (_all, i) => link(esc(held[Number(i)]!), esc(held[Number(i)]!)));
    })
    .join("");
}

/**
 * Markdown-ish text to HTML: **bold**, *italic* or _italic_, ~~struck~~, `code`,
 * fenced code blocks, lines starting with "> " as a quote, and links.
 * `rich` is false when the text had no formatting, so no `formatted_body` is needed.
 */
export function toHtml(text: string): { html: string; rich: boolean } {
  const rich = { yes: false };
  const out: string[] = [];
  const blocks = text.replace(/\u0000/g, "").split(/```(?:[\w+-]*\n)?([\s\S]*?)```/);
  blocks.forEach((block, i) => {
    if (i % 2 === 1) {
      rich.yes = true;
      out.push(`<pre><code>${esc(block.replace(/\n$/, ""))}</code></pre>`);
      return;
    }
    const lines = block.replace(/^\n+|\n+$/g, "").split("\n");
    if (lines.length === 1 && lines[0] === "") return;
    let quote: string[] = [];
    const plain: string[] = [];
    const flushQuote = () => {
      if (!quote.length) return;
      rich.yes = true;
      plain.push(`<blockquote>${quote.join("<br>")}</blockquote>`);
      quote = [];
    };
    for (const line of lines) {
      if (line.startsWith("> ")) quote.push(inline(line.slice(2), rich));
      else {
        flushQuote();
        plain.push(inline(line, rich));
      }
    }
    flushQuote();
    // A quote is a block, so no line break is needed on either side of it.
    out.push(plain.join("<br>").replace(/<br>(<blockquote>)|(<\/blockquote>)<br>/g, "$1$2"));
  });
  return { html: out.join(""), rich: rich.yes };
}

// Tags kept from other clients' messages, and what each is written out as.
const KEEP: Record<string, string> = {
  b: "strong", strong: "strong", i: "em", em: "em", u: "u", s: "del", del: "del", strike: "del",
  code: "code", pre: "pre", br: "br", hr: "br", p: "p", blockquote: "blockquote",
  ul: "ul", ol: "ol", li: "li", a: "a", sup: "sup", sub: "sub",
  h1: "strong", h2: "strong", h3: "strong", h4: "strong", h5: "strong", h6: "strong",
};
// Tags whose contents are thrown away with them. `mx-reply` is the quoted parent old clients repeat.
const DROP_WITH_CONTENT = new Set(["script", "style", "mx-reply", "iframe", "object", "embed", "template", "head", "title", "svg", "math", "noscript", "textarea", "select"]);
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const HREF = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const ENTITY_URL = /https?:\/\/(?:[^\s<>&"'`]|&amp;)*(?:[^\s<>&"'`.,;:!?)\]}]|&amp;)/g;

/** Text between tags: already HTML, so keep its entities and escape whatever else could start a tag. */
function cleanText(text: string, autolink: boolean): string {
  const safe = text
    .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#[0-9]{1,7}|#x[0-9a-fA-F]{1,6});)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  return autolink ? safe.replace(ENTITY_URL, (url) => link(url, url)) : safe;
}

/** Cuts another client's HTML down to the tags above, with links limited to http, https and mailto. */
export function sanitise(input: string): string {
  const html = input.slice(0, 60_000);
  const open: string[] = [];
  let out = "";
  let at = 0;
  let skipUntil: string | null = null;
  const text = (to: number) => {
    if (!skipUntil && to > at) out += cleanText(html.slice(at, to), !open.some((tag) => tag === "a" || tag === "code" || tag === "pre"));
  };
  for (const match of html.matchAll(TAG)) {
    text(match.index);
    at = match.index + match[0].length;
    const name = match[2]?.toLowerCase();
    if (!name) continue; // a comment
    const closing = match[1] === "/";
    if (skipUntil) {
      if (closing && name === skipUntil) skipUntil = null;
      continue;
    }
    if (DROP_WITH_CONTENT.has(name)) {
      if (!closing && !match[3]?.trimEnd().endsWith("/")) skipUntil = name;
      continue;
    }
    const tag = KEEP[name];
    if (!tag) continue;
    if (tag === "br") {
      if (!closing) out += "<br>";
      continue;
    }
    if (closing) {
      const from = open.lastIndexOf(tag);
      if (from === -1) continue;
      while (open.length > from) out += `</${open.pop()}>`;
      if (name.startsWith("h") && name.length === 2) out += "<br>";
      continue;
    }
    if (open.length >= 40) continue;
    if (tag === "a") {
      const found = HREF.exec(match[3] ?? "");
      const href = (found?.[1] ?? found?.[2] ?? found?.[3] ?? "").replace(/&amp;/g, "&").trim();
      if (!/^(?:https?:\/\/|mailto:)[^\s\u0000-\u001f]+$/i.test(href)) continue;
      out += `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer nofollow">`;
    } else out += `<${tag}>`;
    open.push(tag);
  }
  text(html.length);
  while (open.length) out += `</${open.pop()}>`;
  return out;
}

/** Roughly the text of some HTML, for previews. */
export const stripTags = (html: string) =>
  html
    .replace(/<mx-reply>[\s\S]*?<\/mx-reply>/g, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
