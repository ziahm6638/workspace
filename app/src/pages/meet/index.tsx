import { VideoIcon } from "lucide-react";
import { NotConnected } from "@/components/not-connected";

export default function Meet() {
  return <NotConnected icon={VideoIcon} label="Meet" pending="Meetings need a LiveKit server, which is not wired in yet." />;
}
