import type { FieldValues } from "react-hook-form";

import { getStringProp } from "@admin/common/form/form-control-utils";
import type { FormControlComponentProps } from "@admin/common/form/types";
import { useUiText } from "@admin/common/i18n";
import { parseSettingContent } from "../contract/setting-content.ts";

export function CmsParagraphControl<TValues extends FieldValues>({
  fieldSchema,
}: FormControlComponentProps<TValues>) {
  const uiText = useUiText();
  const content = uiText(getStringProp(fieldSchema.props, "content") ?? "");
  const parts = parseSettingContent(content);
  return (
    <p className="text-sm leading-6 whitespace-pre-line text-muted-foreground">
      {parts.map((part, index) => part.type === "link" ? (
        <a
          key={index}
          className="font-medium text-foreground underline decoration-foreground/40 underline-offset-4 hover:decoration-foreground"
          href={part.href}
          rel="noopener noreferrer"
          target="_blank"
        >
          {part.text}
        </a>
      ) : (
        <span key={index}>{part.text}</span>
      ))}
    </p>
  );
}
