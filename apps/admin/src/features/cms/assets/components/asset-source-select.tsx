import { HardDrive } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@admin/common/ui/select";
import type { CmsAssetSource } from "../lib/asset";

type Props = {
  sourceId: string;
  sources: readonly CmsAssetSource[];
  onValueChange: (sourceId: string) => void;
};

export function AssetSourceSelect({ sourceId, sources, onValueChange }: Props) {
  return (
    <Select value={sourceId} onValueChange={onValueChange}>
      <SelectTrigger className="h-6! w-fit border-0 px-1 shadow-none">
        <HardDrive className="size-4" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {sources.map((source) => (
          <SelectItem key={source.id} value={source.id}>
            {source.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
