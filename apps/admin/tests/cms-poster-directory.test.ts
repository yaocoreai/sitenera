import assert from "node:assert/strict";
import test from "node:test";
import {
  cmsAssetCardImageUrl,
  cmsAssetColumnThumbnail,
  youtubeResourceIdFromDeliveryUrl,
  missingYoutubePosterTargets,
  providerPosterSourceUrl,
} from "@admin/features/cms/assets/lib/poster-card.ts";
import {
  chooseExistingPoster,
  findRootDirectoryId,
  isProviderPosterUrl,
  looseProviderPosters,
  canonicalPosterResourceUrl,
  posterDirectoryName,
  posterDuplicateExtras,
  posterLookupKeyword,
  posterLooseKeywords,
  samePosterResource,
} from "@admin/features/cms/assets/lib/poster-directory.ts";

const directories = [
  { id: "youtube", parentId: null, name: "YouTube" },
  { id: "nested", parentId: "youtube", name: "Vimeo" },
];

test("provider poster folders match a root directory by name", () => {
  assert.equal(posterDirectoryName("youtube"), "YouTube");
  assert.equal(posterDirectoryName("soundcloud"), "SoundCloud");
  assert.equal(findRootDirectoryId(directories, "youtube"), "youtube");
  assert.equal(findRootDirectoryId(directories, " Vimeo "), undefined);
  assert.equal(findRootDirectoryId(directories, "  "), undefined);
});

test("unfiled provider thumbnails are the ones moved into the provider folder", () => {
  const thumbnail = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";
  const items = [
    {
      extensionId: "root",
      revision: 1,
      resourceId: thumbnail,
      assetType: "image",
      extensionStatus: "active",
      directoryIds: [],
    },
    {
      extensionId: "filed",
      revision: 1,
      resourceId: "https://i.ytimg.com/vi/other/hqdefault.jpg",
      assetType: "image",
      extensionStatus: "active",
      directoryIds: ["photos"],
    },
    {
      extensionId: "other",
      revision: 1,
      resourceId: "https://cdn.example.com/cover.jpg",
      assetType: "image",
      extensionStatus: "active",
      directoryIds: [],
    },
  ];
  assert.equal(isProviderPosterUrl("youtube", thumbnail), true);
  assert.equal(isProviderPosterUrl("youtube", "https://i9.ytimg.com/vi/x/hqdefault.jpg"), true);
  assert.equal(isProviderPosterUrl("youtube", "http://i.ytimg.com/vi/x/hqdefault.jpg"), false);
  assert.deepEqual(
    looseProviderPosters(items, "youtube").map((item) => item.extensionId),
    ["root"],
  );
  assert.equal(chooseExistingPoster(items, thumbnail, "youtube-folder")?.extensionId, "root");
  assert.equal(
    chooseExistingPoster(
      [
        ...items,
        {
          extensionId: "folder",
          revision: 2,
          resourceId: thumbnail,
          assetType: "image",
          extensionStatus: "active",
          directoryIds: ["youtube-folder"],
        },
      ],
      thumbnail,
      "youtube-folder",
    )?.extensionId,
    "folder",
  );
});

test("duplicate provider thumbnails collapse to the copy in the provider folder", () => {
  const thumbnail = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg";
  const image = {
    revision: 1,
    assetType: "image",
    extensionStatus: "active",
  };
  const [group] = posterDuplicateExtras(
    [
      { ...image, extensionId: "folder", resourceId: thumbnail, directoryIds: ["youtube"] },
      {
        ...image,
        extensionId: "query",
        resourceId: `${thumbnail}?sqp=1`,
        directoryIds: ["youtube"],
      },
      { ...image, extensionId: "kept", resourceId: thumbnail, directoryIds: ["favorites"] },
    ],
    "youtube",
  );
  assert.equal(group?.keeper.extensionId, "folder");
  assert.deepEqual(
    group?.extras.map((item) => item.extensionId),
    ["query"],
  );
});

test("youtube still gets a poster url when oEmbed has no thumbnail", () => {
  assert.equal(
    providerPosterSourceUrl("youtube", "dQw4w9WgXcQ", " https://cdn.example.com/from-oembed.jpg "),
    "https://cdn.example.com/from-oembed.jpg",
  );
  assert.equal(
    providerPosterSourceUrl("youtube", "dQw4w9WgXcQ"),
    "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  );
  assert.equal(providerPosterSourceUrl("vimeo", "123"), undefined);
  assert.equal(
    providerPosterSourceUrl("youtube", "dQw4w9WgXcQ", "http://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"),
    "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  );
  assert.equal(providerPosterSourceUrl("vimeo", "123", "http://i.vimeocdn.com/video/1"), undefined);
});

test("poster lookup stays inside the browse keyword limit and ignores URL spelling", () => {
  const long = `https://i.vimeocdn.com/video/${"a".repeat(300)}`;
  assert.ok(posterLookupKeyword(long).length <= 255);
  assert.equal(posterLooseKeywords("youtube").includes("ytimg.com"), true);
  assert.equal(
    samePosterResource(
      "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      " HTTPS://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg ",
    ),
    true,
  );
  assert.equal(
    canonicalPosterResourceUrl("https://i.ytimg.com/vi/x/hqdefault.jpg?sqp=1&rs=2#t"),
    "https://i.ytimg.com/vi/x/hqdefault.jpg",
  );
  assert.equal(
    samePosterResource(
      "https://i.ytimg.com/vi/x/hqdefault.jpg?sqp=1",
      "https://i.ytimg.com/vi/x/hqdefault.jpg",
    ),
    true,
  );
  assert.equal(
    canonicalPosterResourceUrl("https://cdn.example.com/a.jpg?token=1"),
    "https://cdn.example.com/a.jpg?token=1",
  );
  assert.equal(
    chooseExistingPoster(
      [
        {
          extensionId: "normalized",
          resourceId: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
          assetType: "image",
          extensionStatus: "active",
          directoryIds: ["youtube"],
        },
      ],
      "HTTPS://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      "youtube",
    )?.extensionId,
    "normalized",
  );
});

test("viewed youtube videos without a poster are the ones attached", () => {
  assert.deepEqual(
    missingYoutubePosterTargets([
      { extensionId: "video", revision: 2, resourceId: "dQw4w9WgXcQ", assetType: "video" },
      {
        extensionId: "has-poster",
        revision: 1,
        resourceId: "abcdefghijk",
        assetType: "video",
        posterExtensionId: "poster",
      },
      { extensionId: "image", revision: 1, resourceId: "dQw4w9WgXcQ", assetType: "image" },
      { extensionId: "bad", revision: 1, resourceId: "not a video", assetType: "video" },
    ]).map((item) => item.extensionId),
    ["video"],
  );
});

test("youtube cards use the stored poster, then the public thumbnail", () => {
  assert.equal(
    cmsAssetCardImageUrl({
      providerKey: "youtube",
      assetType: "video",
      resourceId: "dQw4w9WgXcQ",
      poster: { url: "https://cdn.example.com/cover.jpg" },
    }),
    "https://cdn.example.com/cover.jpg",
  );
  assert.equal(
    cmsAssetCardImageUrl({
      providerKey: "youtube",
      assetType: "video",
      resourceId: "dQw4w9WgXcQ",
    }),
    "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  );
  assert.equal(
    cmsAssetCardImageUrl({
      providerKey: "vimeo",
      assetType: "video",
      resourceId: "123",
    }),
    undefined,
  );
  assert.equal(
    cmsAssetCardImageUrl({
      providerKey: "youtube",
      assetType: "video",
      resourceId: "dQw4w9WgXcQ",
      posterExtensionId: "poster-1",
    }),
    "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  );
});

test("entry thumbnails prefer a stored poster, then the image file", () => {
  assert.equal(
    cmsAssetColumnThumbnail({
      type: "image",
      url: "https://cdn.example.com/photo.jpg",
      poster: { url: "https://cdn.example.com/cover.jpg" },
    }),
    "https://cdn.example.com/cover.jpg",
  );
  assert.equal(
    cmsAssetColumnThumbnail({
      type: "image",
      url: "https://cdn.example.com/photo.jpg",
    }),
    "https://cdn.example.com/photo.jpg",
  );
  assert.equal(
    cmsAssetColumnThumbnail({
      type: "video",
      provider: "youtube",
      url: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    }),
    "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  );
  assert.equal(cmsAssetColumnThumbnail({ type: "video", url: "https://cdn.example.com/clip.mp4" }), undefined);
});

test("editor embed urls still identify a youtube video", () => {
  assert.equal(
    youtubeResourceIdFromDeliveryUrl(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    ),
    "dQw4w9WgXcQ",
  );
  assert.equal(
    youtubeResourceIdFromDeliveryUrl("https://cdn.example.com/clip.mp4"),
    undefined,
  );
});
