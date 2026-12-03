import { Fragment } from "react";
import { navigate } from "@/lib/nav";

const URL_IN_TEXT = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;

/** Plain text with the web addresses in it made into links. One that points into this app opens without a reload. */
export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {text.split(URL_IN_TEXT).map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
        const here = part.startsWith(`${location.origin}/`) && !part.startsWith(`${location.origin}/join/`);
        return (
          <a
            className="break-all text-foreground underline underline-offset-2 hover:no-underline"
            href={part}
            key={i}
            onClick={(event) => {
              if (!here || event.metaKey || event.ctrlKey || event.shiftKey) return;
              event.preventDefault();
              navigate(part.slice(location.origin.length));
            }}
            rel="noreferrer"
            target={here ? undefined : "_blank"}
          >
            {part}
          </a>
        );
      })}
    </>
  );
}
