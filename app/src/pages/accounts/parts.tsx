// The grouped rows the settings pages are built from. The layout follows the devl
// "Security Settings" screen (https://devl.dev/screens/security-settings, MIT),
// cut down to the header, the card and the fold-out form.

import { CheckIcon, CopyIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function SectionHeader({ title, description, action }: { title: string; description: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
        <h2 className="font-medium text-sm">{title}</h2>
        <p className="text-pretty text-muted-foreground text-sm">{description}</p>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mt-3 overflow-hidden rounded-xl border bg-card", className)}>{children}</div>;
}

/** A row of a card: what it is on the left, what you can do on the right. */
export function Row({ title, detail, children }: { title: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5">
      <div className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
        <span className="font-medium text-sm">{title}</span>
        {detail && <span className="text-pretty text-muted-foreground text-xs">{detail}</span>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

export function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          animate={{ height: "auto", opacity: 1 }}
          className="overflow-hidden"
          exit={{ height: 0, opacity: 0 }}
          initial={{ height: 0, opacity: 0 }}
          transition={reduce ? { duration: 0 } : { duration: 0.2, ease: "easeOut" }}
        >
          <div className="border-t bg-muted/30 px-4 py-3.5">{children}</div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Problem({ children, className }: { children: ReactNode; className?: string }) {
  if (!children) return null;
  return (
    <p className={cn("text-pretty text-destructive-foreground text-sm", className)} role="alert">
      {children}
    </p>
  );
}

export function useCopy() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // No clipboard here. The text is on the page to be selected by hand.
    }
  };
  return [copied, copy] as const;
}

/** A link or key that is shown once, with a button to copy it. */
export function CopyLine({ value, label }: { value: string; label: string }) {
  const [copied, copy] = useCopy();
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 select-all truncate rounded-lg border bg-background px-2.5 py-1.5 font-mono text-xs" title={value}>
        {value}
      </code>
      <Button aria-label={label} className="shrink-0" onClick={() => copy(value)} size="sm" variant="outline">
        {copied ? <CheckIcon /> : <CopyIcon />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
