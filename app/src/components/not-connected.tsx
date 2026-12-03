import type { LucideIcon } from "lucide-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

export function NotConnected({ icon: Icon, label, pending }: { icon: LucideIcon; label: string; pending: string }) {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon />
        </EmptyMedia>
        <EmptyTitle>{label} is not connected yet</EmptyTitle>
        <EmptyDescription>{pending}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}
