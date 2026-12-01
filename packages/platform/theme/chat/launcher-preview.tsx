import { useState } from "react";
import { MessageCircle } from "lucide-react";

export default function ChatLauncherPreview({ launcherIcon = "" }: { launcherIcon?: string }) {
  return (
    <div aria-hidden="true" className="pointer-events-none grid w-full place-items-center py-[8vw] font-sans">
      <div data-chat-launcher-preview className="relative grid size-[48vw] place-items-center overflow-hidden rounded-full bg-accent text-white shadow-lg shadow-accent/30">
        <PreviewImage src={launcherIcon} glyph="size-[20.57vw]" />
      </div>
    </div>
  );
}

function PreviewImage({ src, glyph }: { src: string; glyph: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return <MessageCircle className={glyph} aria-hidden="true" />;
  return <img src={src} alt="" draggable={false} className={`${glyph} object-contain`} onError={() => setFailed(true)} />;
}
