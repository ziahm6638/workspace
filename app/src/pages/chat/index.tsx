import { MessageSquareIcon } from "lucide-react";
import { NotConnected } from "@/components/not-connected";

export default function Chat() {
  return <NotConnected icon={MessageSquareIcon} label="Chat" pending="Your Matrix rooms on the Tuwunel server will appear here." />;
}
