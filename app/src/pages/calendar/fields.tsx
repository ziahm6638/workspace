import type { ReactNode } from "react";
import type { CalendarTone } from "@/components/calendar-week";
import { Label } from "@/components/ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { TONES, toneDot } from "./api";

/** A labelled form row. */
export function Field({ label, htmlFor, hint, children, className }: { label: string; htmlFor?: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  );
}

/** A select over a fixed list of choices. */
export function Pick<T extends string>({
  value,
  onChange,
  items,
  label,
  disabled,
  size,
  className,
}: {
  value: T;
  onChange: (value: T) => void;
  items: { value: T; label: string; tone?: CalendarTone }[];
  label: string;
  disabled?: boolean;
  size?: "sm" | "default";
  className?: string;
}) {
  return (
    <Select disabled={disabled} items={items} onValueChange={(v) => v && onChange(v as T)} value={value}>
      <SelectTrigger aria-label={label} className={className} size={size}>
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <span className="flex min-w-0 items-center gap-2">
              {item.tone && <span className={cn("size-2 shrink-0 rounded-full", toneDot[item.tone])} />}
              <span className="truncate">{item.label}</span>
            </span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Five colour dots to choose a calendar's colour from. */
export function TonePicker({ value, onChange, disabled }: { value: CalendarTone; onChange: (tone: CalendarTone) => void; disabled?: boolean }) {
  return (
    <div aria-label="Colour" className="flex shrink-0 items-center gap-1" role="group">
      {TONES.map((tone) => (
        <button
          aria-label={tone}
          aria-pressed={tone === value}
          className={cn(
            "flex size-6 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-60",
            tone === value && "ring-2 ring-foreground/30",
          )}
          disabled={disabled}
          key={tone}
          onClick={() => onChange(tone)}
          type="button"
        >
          <span className={cn("size-3.5 rounded-full", toneDot[tone])} />
        </button>
      ))}
    </div>
  );
}
