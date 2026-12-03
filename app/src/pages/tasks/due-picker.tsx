import { CalendarIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverPopup, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { dueLabel, endOfDay } from "./api";

const inDays = (days: number) => {
  const day = new Date();
  day.setDate(day.getDate() + days);
  return day;
};

/** Picks a due day: the usual choices first, then a calendar. `value` is an ISO time or null. */
export function DuePicker({
  value,
  onChange,
  overdue,
  disabled,
  size = "sm",
  emptyLabel = "No due date",
  className,
}: {
  value: string | null;
  onChange: (due: string | null) => void;
  overdue?: boolean;
  disabled?: boolean;
  size?: "sm" | "default";
  emptyLabel?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const pick = (day: Date | null) => {
    onChange(day ? endOfDay(day) : null);
    setOpen(false);
  };
  const shortcuts: [string, Date][] = [
    ["Today", inDays(0)],
    ["Tomorrow", inDays(1)],
    ["In a week", inDays(7)],
  ];
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            className={cn("justify-start font-normal", !value && "text-muted-foreground", overdue && "text-destructive-foreground", className)}
            disabled={disabled}
            size={size}
            variant="outline"
          />
        }
      >
        <CalendarIcon />
        {value ? (overdue ? `Overdue · ${dueLabel(value)}` : dueLabel(value)) : emptyLabel}
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-auto">
        <div className="flex flex-wrap gap-1.5 pb-2">
          {shortcuts.map(([label, day]) => (
            <Button key={label} onClick={() => pick(day)} size="xs" variant="outline">
              {label}
            </Button>
          ))}
          {value && (
            <Button onClick={() => pick(null)} size="xs" variant="ghost">
              No date
            </Button>
          )}
        </div>
        <Calendar
          defaultMonth={value ? new Date(value) : undefined}
          mode="single"
          onSelect={(day: Date | undefined) => day && pick(day)}
          selected={value ? new Date(value) : undefined}
        />
      </PopoverPopup>
    </Popover>
  );
}
