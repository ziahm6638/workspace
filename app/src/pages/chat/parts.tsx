// Small pieces shared by the chat page. The avatar and its tones come from the
// devl "Team Chat" screen (https://devl.dev/screens/team-chat, MIT), edited to
// pick a tone from the person's id.

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

const tones = [
  "bg-blue-500/14 text-blue-700 dark:text-blue-300",
  "bg-orange-500/14 text-orange-700 dark:text-orange-300",
  "bg-teal-500/16 text-teal-700 dark:text-teal-300",
  "bg-violet-500/16 text-violet-700 dark:text-violet-300",
  "bg-rose-500/14 text-rose-700 dark:text-rose-300",
  "bg-amber-500/18 text-amber-800 dark:text-amber-300",
  "bg-emerald-500/16 text-emerald-700 dark:text-emerald-300",
  "bg-sky-500/16 text-sky-700 dark:text-sky-300",
];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0] ?? "")
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";

export function PersonAvatar({ id, name, size = "size-9" }: { id: string; name: string; size?: string }) {
  let sum = 0;
  for (let i = 0; i < id.length; i++) sum = (sum + id.charCodeAt(i) * (i + 1)) % 997;
  const small = size === "size-5" || size === "size-6";
  return (
    <Avatar className={cn("shrink-0", size, small ? "rounded-md" : "rounded-lg")}>
      <AvatarFallback className={cn("font-medium", small ? "rounded-md text-[10px]" : "rounded-lg text-xs", tones[sum % tones.length])}>
        {initials(name)}
      </AvatarFallback>
    </Avatar>
  );
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
const withYear = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" });
const short = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

export const timeOf = (ts: number) => clock.format(ts);
export const dayKey = (ts: number) => new Date(ts).toDateString();

const daysAgo = (ts: number) => {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((start(new Date()) - start(new Date(ts))) / 86_400_000);
};

/** "Today", "Yesterday", or the date. */
export function dayLabel(ts: number) {
  const ago = daysAgo(ts);
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return new Date(ts).getFullYear() === new Date().getFullYear() ? weekday.format(ts) : withYear.format(ts);
}

/** For the list of conversations: the time today, otherwise a short date. */
export function whenShort(ts: number) {
  if (!ts) return "";
  const ago = daysAgo(ts);
  return ago === 0 ? timeOf(ts) : ago === 1 ? "Yesterday" : short.format(ts);
}

export function fileSize(bytes: number | null) {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * A message body. The HTML is made by the app server, which escapes everything
 * and writes out only a short list of tags itself (server/routes/chat/format.ts).
 */
export function Body({ html, className }: { html: string; className?: string }) {
  return (
    <div
      className={cn(
        "text-pretty leading-6 [overflow-wrap:anywhere]",
        "[&_a]:text-info-foreground [&_a]:underline [&_a]:underline-offset-2",
        "[&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em]",
        "[&_pre]:my-1 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:bg-muted/60 [&_pre]:p-2.5 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "[&_blockquote]:my-1 [&_blockquote]:border-s-2 [&_blockquote]:ps-2.5 [&_blockquote]:text-muted-foreground",
        "[&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5 [&_p+p]:mt-1.5",
        className,
      )}
      // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitised on the server, see above
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
