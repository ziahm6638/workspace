import { InfoIcon } from "lucide-react";
import type { ReactNode } from "react";

export function SampleNote({ children }: { children: ReactNode }) {
  return (
    <p className="flex shrink-0 items-start gap-2 border-b bg-muted/50 px-4 py-2 text-muted-foreground text-xs">
      <InfoIcon aria-hidden className="mt-px size-3.5 shrink-0" />
      {children}
    </p>
  );
}
