import { CheckSquareIcon } from "lucide-react";
import { NotConnected } from "@/components/not-connected";

export default function Tasks() {
  return <NotConnected icon={CheckSquareIcon} label="Tasks" pending="Your projects and tasks from Vikunja will appear here." />;
}
