import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@admin/common/ui/input-group";
import { t } from "@admin/common/i18n";


export function PasswordInput({
  className,
  disabled,
  ...props
}: Omit<React.ComponentProps<"input">, "type">) {
  const [visible, setVisible] = useState(false);

  return (
    <InputGroup className={className} data-disabled={disabled ? true : undefined}>
      <InputGroupInput
        {...props}
        type={visible ? "text" : "password"}
        disabled={disabled}
      />
      <InputGroupAddon align="inline-end" className="pl-0">
        <InputGroupButton
          type="button"
          variant="ghost"
          size="icon-sm"
          className="h-full w-9 px-0 hover:bg-transparent"
          disabled={disabled}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? (
            <EyeOff className="size-4 text-muted-foreground" />
          ) : (
            <Eye className="size-4 text-muted-foreground" />
          )}
          <span className="sr-only">{visible ? t("Hide password") : t("Show password")}</span>
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
