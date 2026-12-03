import { CalendarWeek } from "@/components/calendar-week";
import { SampleNote } from "@/components/sample-note";

export default function Calendar() {
  return (
    <div className="flex h-full flex-col">
      <SampleNote>These are sample events. Your Stalwart calendars will replace them once this page is connected.</SampleNote>
      <CalendarWeek className="h-auto min-h-0 flex-1" />
    </div>
  );
}
