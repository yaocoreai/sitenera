import { defineValidator } from "../../../common/route/validator.ts";

export const adminIconValidator = defineValidator((s) => ({
  icon: s.object({
    color: s.single(s.string().trim().lowercase().pattern("^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$")).optional(),
  }),
}));
