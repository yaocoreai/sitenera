import type { Database } from "@platform/capability/contracts.ts";
import type { Config } from "../../common/config/contracts.ts";
import {
  readCommentAdminTarget,
  readCommentPublicTarget,
  type CommentAdminTarget,
  type CommentPublicTarget,
} from "../cms/service.ts";
import { CommentValidationError } from "./errors.ts";

export type CommentTargetReader = Readonly<{
  targetType: string;
  readPublic(database: Database, config: Config, targetId: string): Promise<CommentPublicTarget>;
  readAdmin(database: Database, config: Config, targetId: string): Promise<CommentAdminTarget>;
}>;

const readers = new Map<string, CommentTargetReader>();

readers.set("cms.entry", cmsReader("cms.entry"));
readers.set("cms.site", cmsReader("cms.site"));

export function registerCommentTarget(reader: CommentTargetReader) {
  if (!/^[a-z][a-z0-9.-]*$/.test(reader.targetType) || reader.targetType.length > 64) {
    throw new CommentValidationError("Invalid target type");
  }
  readers.set(reader.targetType, reader);
}

export function commentTargetReader(targetType: string) {
  const reader = readers.get(targetType);
  if (!reader) throw new CommentValidationError("Unknown comment target");
  return reader;
}

export function commentTargetTypes() {
  return [...readers.keys()];
}

function cmsReader(targetType: string): CommentTargetReader {
  return {
    targetType,
    readPublic: (database, config, targetId) => readCommentPublicTarget(database, config, targetType, targetId),
    readAdmin: (database, config, targetId) => readCommentAdminTarget(database, config, targetType, targetId),
  };
}
