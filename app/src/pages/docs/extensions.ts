// What the editor can hold, and how it is tied to the live document.

import { Extension, type Extensions } from "@tiptap/core";
import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import StarterKit from "@tiptap/starter-kit";
import { LoroEphemeralCursorPlugin, LoroSyncPlugin, LoroUndoPlugin, redo, undo } from "loro-prosemirror";
import type { LiveDoc } from "./live";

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
    Image.configure({ allowBase64: false }),
  ];
}

/** Ties the editor to the live document: content, undo, and other people's cursors. */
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
