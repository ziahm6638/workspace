// Turns a document into a Markdown or an HTML file to keep.

import type { JSONContent } from "@tiptap/core";

// ---- Markdown ----

const escapeText = (text: string) => text.replace(/([\\`*_[\]<>])/g, "\\$1").replace(/^(#{1,6} |[-+] |\d+[.)] |>)/gm, "\\$1");

function inline(nodes: JSONContent[] | undefined): string {
  return (nodes ?? [])
    .map((node) => {
      if (node.type === "hardBreak") return "  \n";
      if (node.type === "image") return image(node);
      if (node.type !== "text") return inline(node.content);
      const marks = new Map((node.marks ?? []).map((m) => [m.type, m.attrs ?? {}]));
      const raw = node.text ?? "";
      if (marks.has("code")) {
        const fence = raw.includes("`") ? "``" : "`";
        return `${fence}${raw}${fence}`;
      }
      // Markers must hug the words, so spaces at either end stay outside them.
      const [, before = "", body = "", after = ""] = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw) ?? [];
      if (!body) return raw;
      let out = escapeText(body);
      if (marks.has("bold")) out = `**${out}**`;
      if (marks.has("italic")) out = `*${out}*`;
      if (marks.has("strike")) out = `~~${out}~~`;
      if (marks.has("underline")) out = `<u>${out}</u>`;
      const href = marks.get("link")?.href as string | undefined;
      if (href) out = `[${out}](${href.replace(/[()\s]/g, encodeURIComponent)})`;
      return before + out + after;
    })
    .join("");
}

const absolute = (src: string) => new URL(src, location.origin).href;
const image = (node: JSONContent) => `![${escapeText(String(node.attrs?.alt ?? ""))}](${absolute(String(node.attrs?.src ?? ""))})`;
const indent = (text: string, by: string) => text.replace(/\n(?!\n|$)/g, `\n${by}`);

function list(node: JSONContent, marker: (index: number, item: JSONContent) => string): string {
  return (node.content ?? [])
    .map((item, i) => {
      const lead = marker(i, item);
      return lead + indent(blocks(item.content, true), " ".repeat(lead.length));
    })
    .join("\n");
}

function table(node: JSONContent): string {
  const rows = (node.content ?? []).map((row) =>
    (row.content ?? []).map((cell) =>
      (cell.content ?? [])
        .map((block) => inline(block.content))
        .join("<br>")
        .replace(/\|/g, "\\|")
        .replace(/\n/g, " "),
    ),
  );
  const width = Math.max(1, ...rows.map((r) => r.length));
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  const [head = [], ...body] = rows;
  return [line(head), line(Array(width).fill("---")), ...body.map(line)].join("\n");
}

function block(node: JSONContent): string {
  switch (node.type) {
    case "paragraph":
      return inline(node.content);
    case "heading":
      return `${"#".repeat(Number(node.attrs?.level) || 1)} ${inline(node.content)}`;
    case "bulletList":
      return list(node, () => "- ");
    case "orderedList":
      return list(node, (i) => `${(Number(node.attrs?.start) || 1) + i}. `);
    case "taskList":
      return list(node, (_, item) => (item.attrs?.checked ? "- [x] " : "- [ ] "));
    case "blockquote":
      return blocks(node.content)
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"))
        .join("\n");
    case "codeBlock": {
      const text = (node.content ?? []).map((n) => n.text ?? "").join("");
      const fence = text.includes("```") ? "````" : "```";
      return `${fence}${node.attrs?.language ?? ""}\n${text}\n${fence}`;
    }
    case "horizontalRule":
      return "---";
    case "image":
      return image(node);
    case "table":
      return table(node);
    default:
      return node.content ? blocks(node.content) : "";
  }
}

function blocks(nodes: JSONContent[] | undefined, tight = false): string {
  return (nodes ?? []).map(block).join(tight ? "\n" : "\n\n");
}

export function toMarkdown(title: string, doc: JSONContent): string {
  const body = blocks(doc.content).trim();
  // A document that opens with its own top heading does not need the title said twice.
  const first = doc.content?.[0];
  const headed = first?.type === "heading" && first.attrs?.level === 1;
  return `${headed ? "" : `# ${escapeText(title)}\n\n`}${body}\n`;
}

// ---- HTML ----

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

const STYLE = `body{font:16px/1.6 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1a1a1a}
h1,h2,h3{line-height:1.25}img{max-width:100%;height:auto}pre{background:#f4f4f5;padding:.75rem 1rem;border-radius:.5rem;overflow:auto}
code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.9em}blockquote{margin:1rem 0;padding-left:1rem;border-left:3px solid #d4d4d8;color:#52525b}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #d4d4d8;padding:.4rem .6rem;text-align:left;vertical-align:top}th{background:#f4f4f5}
ul[data-type=taskList]{list-style:none;padding-left:0}ul[data-type=taskList] li{display:flex;gap:.5rem}ul[data-type=taskList] li>div{flex:1}ul[data-type=taskList] p{margin:0}
hr{border:0;border-top:1px solid #d4d4d8;margin:2rem 0}`;

async function dataUrl(src: string): Promise<string> {
  const blob = await (await fetch(src)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** A page that stands on its own: the pictures stored by this app are written into the file. */
export async function toHtml(title: string, bodyHtml: string): Promise<string> {
  const holder = new DOMParser().parseFromString(`<body>${bodyHtml}</body>`, "text/html");
  for (const img of holder.querySelectorAll("img")) {
    const src = img.getAttribute("src") ?? "";
    if (!src.startsWith("/api/docs/images/")) continue;
    try {
      img.setAttribute("src", await dataUrl(src));
    } catch {
      img.setAttribute("src", absolute(src));
    }
  }
  if (holder.body.firstElementChild?.tagName !== "H1") {
    const heading = holder.createElement("h1");
    heading.textContent = title;
    holder.body.prepend(heading);
  }
  // Checkboxes in a file are for reading.
  for (const box of holder.querySelectorAll("input[type=checkbox]")) box.setAttribute("disabled", "");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${holder.body.innerHTML}
</body>
</html>
`;
}

export function save(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** A file name made from a title. */
export const fileName = (title: string, ext: string) => `${title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Untitled"}.${ext}`;
