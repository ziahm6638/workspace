// What the editor can hold, and how it is tied to the live document.

import { Extension, type Extensions, InputRule, mergeAttributes } from "@tiptap/core";
import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";
import { LoroEphemeralCursorPlugin, LoroSyncPlugin, LoroUndoPlugin, redo, undo } from "loro-prosemirror";
import type { LiveDoc } from "./live";

/** Typing "- [ ] " turns a bullet into a check list, the way Markdown writes one. */
const CheckShortcut = Extension.create({
  name: "checkShortcut",
  priority: 200, // ahead of the check list's own rule, which does not look inside a bullet
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ x])?\]\s$/,
        handler: ({ state, range, match, chain }) => {
          const { $from } = state.selection;
          if ($from.depth < 2 || $from.node(-1).type.name !== "listItem" || $from.node(-2).type.name !== "bulletList") return null;
          chain()
            .deleteRange(range)
            .toggleTaskList()
            .updateAttributes("taskItem", { checked: match[1] === "x" })
            .run();
        },
      }),
    ];
  },
});

/**
 * A picture stored by this app. An address that points anywhere else is not loaded,
 * so nobody can make a document call out to another server when it is opened.
 */
const Picture = Image.extend({
  renderHTML({ HTMLAttributes }) {
    const src = String(HTMLAttributes.src ?? "");
    const own = /^\/api\/docs\/images\/[\w-]+$/.test(src);
    return ["img", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, { src: own ? src : null, loading: "lazy" })];
  },
}).configure({ allowBase64: false });

/** The kinds of content a document has. The same list is used to edit one and to show an old one. */
export function content(options: { editing: boolean }): Extensions {
  return [
    StarterKit.configure({
      // Undo comes from the live document, so it only takes back your own edits.
      undoRedo: false,
      // A trailing empty paragraph is added by the editor itself, which someone who can only read must not do.
      trailingNode: options.editing ? {} : false,
      link: { openOnClick: !options.editing, autolink: true, defaultProtocol: "https", HTMLAttributes: { rel: "noopener noreferrer nofollow", target: "_blank" } },
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    Picture,
    ...(options.editing ? [CheckShortcut] : []),
  ];
}

/** Ties the editor to the live document, so edits and undo go through it and other people's cursors are drawn. */
export function live(session: LiveDoc, me: { name: string }) {
  const colourOf = (peer: string) => session.person(peer)?.colour ?? "#6b7280";
  return Extension.create({
    name: "live",
    addProseMirrorPlugins() {
      return [
        LoroSyncPlugin({ doc: session.doc as never }),
        LoroUndoPlugin({ doc: session.doc }),
        LoroEphemeralCursorPlugin(session.presence, {
          user: { name: me.name, color: "" },
          // Names and colours come from the server's list of who is here, not from what a browser says about itself.
          createCursor: (peer) => {
            const caret = document.createElement("span");
            caret.className = "doc-caret";
            caret.style.borderColor = colourOf(peer);
            const flag = document.createElement("span");
            flag.className = "doc-caret-flag";
            flag.style.backgroundColor = colourOf(peer);
            flag.textContent = session.person(peer)?.name ?? "Someone";
            caret.append("⁠", flag, "⁠");
            return caret;
          },
          createSelection: (peer) => ({ class: "doc-selection", style: `background-color: ${colourOf(peer)}33` }),
        }),
      ];
    },
    addKeyboardShortcuts() {
      const run = (command: typeof undo) => () => command(this.editor.state, this.editor.view.dispatch);
      return { "Mod-z": run(undo), "Mod-y": run(redo), "Mod-Shift-z": run(redo) };
    },
  });
}

export const placeholder = Placeholder.configure({ placeholder: "Write something, or type / for blocks" });
