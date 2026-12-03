import { Drive } from "@/components/drive";
import { SampleNote } from "@/components/sample-note";

export default function Files() {
  return (
    <div className="flex h-full flex-col">
      <SampleNote>These are sample files. Your OpenCloud files will replace them once this page is connected.</SampleNote>
      <Drive className="h-auto min-h-0 flex-1" workspace="Sample files" />
    </div>
  );
}
