import { MailIcon } from "lucide-react";
import { NotConnected } from "@/components/not-connected";

export default function Mail() {
  return <NotConnected icon={MailIcon} label="Mail" pending="Your mailbox on the Stalwart server will appear here." />;
}
