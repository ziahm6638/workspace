// Edited from the devl "Presence Bar" component (https://devl.dev/components/presence-bar).
// The original is a whole card with a title, a "viewing" count and a way to
// follow someone around the page. This keeps its row of faces: one per person,
// springing in and out, a tooltip with the name, and a "+N" when there are too
// many. Colours are given by the server instead of chosen from a fixed set.

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface PresencePerson {
  id: string;
  name: string;
  /** Shown under the name in the tooltip. */
  note?: string;
  colour: string;
}

const spring = { type: "spring", stiffness: 520, damping: 34 } as const;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

export function PresenceBar({ people, max = 3, className }: { people: PresencePerson[]; max?: number; className?: string }) {
  const reduce = useReducedMotion();
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  if (people.length === 0) return null;

  return (
    <TooltipProvider delay={300}>
      <div aria-label={`${people.length} other ${people.length === 1 ? "person" : "people"} here`} className={cn("flex items-center", className)} role="group">
        <AnimatePresence initial={false} mode="popLayout">
          {shown.map((p, i) => (
            <motion.div
              animate={{ opacity: 1, scale: 1, x: 0 }}
              className={cn("relative", i > 0 && "-ms-2")}
              exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.14 } }}
              initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.8, x: 8 }}
              key={p.id}
              layout
              style={{ zIndex: shown.length - i }}
              transition={reduce ? { duration: 0 } : spring}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      className="block rounded-full bg-background p-[2px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      tabIndex={0}
                    />
                  }
                >
                  <span
                    className="flex size-7 select-none items-center justify-center rounded-full font-medium text-[10px] text-white"
                    style={{ backgroundColor: p.colour }}
                  >
                    {initials(p.name)}
                  </span>
                </TooltipTrigger>
                <TooltipPopup>
                  <span className="font-medium">{p.name}</span>
                  {p.note && <span className="text-muted-foreground"> · {p.note}</span>}
                </TooltipPopup>
              </Tooltip>
            </motion.div>
          ))}
          {rest > 0 && (
            <motion.div
              animate={{ opacity: 1, scale: 1 }}
              className="relative -ms-2"
              exit={{ opacity: 0, scale: 0.8 }}
              initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.8 }}
              key="rest"
              layout
              transition={reduce ? { duration: 0 } : spring}
            >
              <span className="block rounded-full bg-background p-[2px]">
                <span className="flex size-7 items-center justify-center rounded-full bg-muted font-medium text-[10px] text-muted-foreground tabular-nums ring-1 ring-border ring-inset">
                  +{rest}
                </span>
              </span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </TooltipProvider>
  );
}
