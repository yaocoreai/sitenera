export type PlaceholderName = "image" | "video" | "product" | "avatar" | "article" | "collection";

export type PlaceholderOptions = Readonly<{
  width?: number;
  height?: number;
  backgroundColor?: string;
  foregroundColor?: string;
}>;

export type PlaceholderDefinition = Readonly<{
  width: number;
  height: number;
  viewBoxWidth: number;
  viewBoxHeight: number;
  body: string;
}>;
