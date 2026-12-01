import { defineValidator } from "../../../common/route/validator.ts";

export const pageValidator = defineValidator((s) => ({
  get: s.object({
    host: s.single(s.string().trim().min(1).max(255)),
    path: s.single(s.string().trim().min(1).max(2048)),
    origin: s.single(s.string().trim().min(1).max(2048)).optional(),
    search: s.single(s.string().max(2048)).optional(),
    referer: s.single(s.string().max(2048)).optional(),
    probe: s.single(s.enum(["recovery", "pagination"])).optional(),
    preview: s.single(s.string().trim().min(1).max(512)).optional(),
    ticket: s.single(s.string().trim().min(1).max(512)).optional(),
    reason: s.single(s.enum(["file", "no-page", "pagination"])).optional(),
  }),
  previewRefs: s.object({
    host: s.string().trim().min(1).max(255),
    ticket: s.string().trim().min(1).max(512),
    webOrigin: s.string().trim().min(1).max(2048),
    locale: s.string().trim().min(1).max(35).optional(),
    documents: s.array(s.unknown()).max(4),
  }),
}));
