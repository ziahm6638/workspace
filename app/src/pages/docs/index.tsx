import { FileTextIcon } from "lucide-react";
import { NotConnected } from "@/components/not-connected";

export default function Docs() {
  return <NotConnected icon={FileTextIcon} label="Docs" pending="Shared documents need the hub server, which is not written yet." />;
}
