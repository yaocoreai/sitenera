import { HardDrive } from "lucide-react";
import { t } from "@admin/common/i18n";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@admin/common/ui/select";

export type StorageMountOption = Readonly<{
  key: string;
  label: string;
  kind: "public" | "site";
  siteId?: string;
}>;

type Props = {
  mountKey: string;
  mounts: readonly StorageMountOption[];
  disabled?: boolean;
  onValueChange: (mountKey: string) => void;
};

export function StorageMountSelect({
  mountKey,
  mounts,
  disabled = false,
  onValueChange,
}: Props) {
  return (
    <Select
      value={mountKey}
      onValueChange={onValueChange}
      disabled={disabled || mounts.length <= 1}
    >
      <SelectTrigger className="h-6! w-fit border-0 px-1 shadow-none">
        <HardDrive className="size-4" />
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {mounts.map((mount) => (
          <SelectItem key={mount.key} value={mount.key}>
            {t(mount.label)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
