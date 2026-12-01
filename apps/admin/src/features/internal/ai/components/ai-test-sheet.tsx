import { useEffect, useRef, useState, type FormEvent } from "react";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";

import type { AITestEvent, AITestStep } from "@admin/api/modules/ai";
import { CodeEditor } from "@admin/common/editor/codemirror";
import { LabelIconTooltip } from "@admin/common/form/label-icon-tooltip";
import { Button } from "@admin/common/ui/button";
import { Label } from "@admin/common/ui/label";
import { Input } from "@admin/common/ui/input";
import { SheetView } from "@admin/common/ui/sheet-view";
import { t, msg } from "@admin/common/i18n";

type AITestSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  example: string;
  language?: string;
  placeholder?: string;
  initialModelId?: string;
  initialProvider?: string;
  onSend: (input: string, modelId: string, provider: string, signal: AbortSignal, receive: (event: AITestEvent) => void) => Promise<void>;
};

export function AITestSheet({
  open,
  onOpenChange,
  title,
  description,
  example,
  language = "plaintext",
  placeholder = msg("Type anything to send"),
  initialModelId,
  initialProvider,
  onSend,
}: AITestSheetProps) {
  const [input, setInput] = useState("");
  const [modelId, setModelId] = useState(initialModelId ?? "");
  const [provider, setProvider] = useState(initialProvider ?? "");
  const [output, setOutput] = useState("");
  const [steps, setSteps] = useState<readonly AITestStep[]>([]);
  const [sending, setSending] = useState(false);

  const [runningTool, setRunningTool] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text || sending || (initialModelId !== undefined && !modelId.trim()) || (initialProvider !== undefined && !provider.trim())) return;
    const controller = new AbortController();
    active.current = controller;
    setRunningTool("");
    setSending(true);
    setOutput("");
    setSteps([]);
    try {
      let completed = false;
      await onSend(text, modelId.trim(), provider.trim(), controller.signal, (event) => {
        if (controller.signal.aborted) return;
        switch (event.type) {
          case "text": setOutput(previous => previous + event.text); break;
          case "tool-start": setRunningTool(event.name); break;
          case "step":
            setSteps(previous => [...previous, event.step]);
            setRunningTool("");
            break;
          case "error": throw new Error(event.message);
          case "done":
            completed = true;
            setOutput(event.output);
            break;
        }
      });
      if (!completed) throw new Error("The response stream ended early.");
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error instanceof Error ? t(error.message) : t("Test failed"));
    } finally {
      active.current = null;
      setRunningTool("");
      setSending(false);
    }
  }

  return (
    <SheetView
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
    >
      <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        {initialProvider !== undefined ? (
          <div className="grid gap-2">
            <Label htmlFor="test-provider">{t("Provider")}</Label>
            <Input id="test-provider" value={provider} onChange={(event) => setProvider(event.target.value)} maxLength={512} disabled={sending} required />
          </div>
        ) : null}
        {initialModelId !== undefined ? (
          <div className="grid gap-2">
            <Label htmlFor="provider-test-model">{t("Model")}</Label>
            <Input id="provider-test-model" value={modelId} onChange={(event) => setModelId(event.target.value)} maxLength={240} disabled={sending} required />
          </div>
        ) : null}
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label>{t("Input")}</Label>
            <LabelIconTooltip label={t("Generate example")}>
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                disabled={sending}
                aria-label={t("Generate example")}
                onClick={() => setInput(t(example))}
              >
                <Sparkles />
              </Button>
            </LabelIconTooltip>
          </div>
          <CodeEditor
            value={input}
            onChange={setInput}
            language={language}
            mode={sending ? "readonly" : "edit"}
            minHeight={180}
            wordWrap
            placeholder={t(placeholder)}
          />
        </div>
        <div className="grid gap-2">
          <Label>{t("Output")}</Label>
          <CodeEditor
            value={output}
            language={language}
            mode="readonly"
            minHeight={180}
            wordWrap
            placeholder={t("The reply appears here")}
          />
        </div>
        <div className="grid gap-2">
          <Label>{t("Steps")}</Label>
          {runningTool && <span role="status">{runningTool}</span>}
          <CodeEditor
            value={steps.length === 0 ? "" : JSON.stringify(steps, null, 2)}
            language="json"
            mode="readonly"
            minHeight={180}
            wordWrap
            placeholder={t("Steps appear here after an agent call.")}
          />
        </div>
        <div className="flex justify-center">
          <Button type="submit" className="w-56" disabled={sending || input.trim().length === 0 || (initialModelId !== undefined && !modelId.trim()) || (initialProvider !== undefined && !provider.trim())}>
            {sending ? t("Sending...") : t("Send")}
          </Button>
        </div>
      </form>
    </SheetView>
  );
}
