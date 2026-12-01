import assert from "node:assert/strict";
import test from "node:test";
import { parseProviderResourceInput } from "@admin/features/cms/assets/lib/provider-resource-input.ts";

const provider = (key: string, fixedAssetType?: "audio" | "video") =>
  ({ key, fixedAssetType }) as Parameters<typeof parseProviderResourceInput>[0];

test("provider share links become the resource ids the service accepts", () => {
  assert.deepEqual(
    parseProviderResourceInput(
      provider("youtube", "video"),
      "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
    ),
    [{ resourceId: "dQw4w9WgXcQ", type: "video" }],
  );
  assert.deepEqual(
    parseProviderResourceInput(provider("youtube", "video"), "https://youtu.be/dQw4w9WgXcQ"),
    [{ resourceId: "dQw4w9WgXcQ", type: "video" }],
  );
  assert.deepEqual(
    parseProviderResourceInput(
      provider("spotify", "audio"),
      "https://open.spotify.com/intl-de/track/4cOdK2wGLETKBW3PvgPWqT",
    ),
    [{ resourceId: "track/4cOdK2wGLETKBW3PvgPWqT", type: "audio" }],
  );
  assert.deepEqual(
    parseProviderResourceInput(
      provider("soundcloud", "audio"),
      "https://w.soundcloud.com/player/?url=https://api.soundcloud.com/tracks/123456789",
    ),
    [{ resourceId: "123456789", type: "audio" }],
  );
  assert.deepEqual(
    parseProviderResourceInput(provider("vimeo", "video"), "https://vimeo.com/123456789"),
    [{ resourceId: "123456789", type: "video" }],
  );
});
