import { defineValidator } from "../../common/route/validator.ts";

export const chatValidator = defineValidator((s) => {
  const ticket = s.string().trim().min(43).max(128);
  return {
    ticket: s.object({
      locale: s.string().trim().max(35).optional(),
      path: s.string().trim().max(500).optional(),
      ticket: ticket.optional(),
      greet: s.boolean().optional(),
      store: s.boolean().optional(),
    }),
    option: s.object({
      ticket,
      optionId: s.string().trim().min(1).max(36),
    }),
    message: s.object({
      ticket,
      content: s.string().trim().min(1).max(2_000),
      locale: s.string().trim().max(35).optional(),
      path: s.string().trim().max(500).optional(),
    }),
    submission: s.object({
      ticket,
      id: s.string().uuid(),
      recordId: s.string().uuid().optional(),
      path: s.string().trim().max(500).optional(),
      locale: s.string().trim().max(35).optional(),
      values: s.json(),
    }),
    choice: s.object({
      ticket,
      id: s.string().uuid(),
      recordId: s.string().uuid().optional(),
      path: s.string().trim().max(500).optional(),
      locale: s.string().trim().max(35).optional(),
      value: s.string().trim().min(1).max(64).optional(),
      values: s.array(s.string().trim().min(1).max(64)).max(12).optional(),
    }),
    site: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
    }),
    activity: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      from: s.single(s.string().date()),
      to: s.single(s.string().date()),
    }),
    settingsWrite: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      greetings: s.json().optional(),
      options: s.json().optional(),
      formEmail: s.object({
        enabled: s.boolean(),
        recipient: s.string().trim().max(254),
        template: s.object({
          subject: s.string().trim().max(200),
          text: s.string().trim().max(8_000),
          html: s.string().trim().max(8_000).optional(),
        }).optional(),
      }).optional(),
      context: s.json().optional(),
      instructions: s.string().trim().min(1).max(100_000).optional(),
      provider: s.string().trim().min(1).max(512).optional(),
      modelId: s.string().trim().min(1).max(240).optional(),
      tools: s.json().optional(),
      enabled: s.boolean().optional(),
      maxSteps: s.integer().min(1).optional(),
    }),
    messageWrite: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid().optional(),
      remark: s.string().trim().max(500).optional(),
      prompt: s.string().trim().max(4_000).optional(),
      keywords: s.string().trim().min(1).max(800),
      kind: s.enum(["knowledge", "message"]),
      type: s.enum(["text", "image", "file", "link", "rich", "social", "choice", "form", "corpus"]),
      content: s.json(),
    }),
    messageDelete: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid(),
    }),
    messagePreview: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      id: s.single(s.string().uuid()),
    }),
    messageResolve: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      ids: s.array(s.string().uuid()).min(1).max(100),
      kind: s.enum(["knowledge", "message"]).optional(),
    }),
    messages: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      page: s.single(s.coerce.integer().min(1)).default(1),
      pageSize: s.single(s.coerce.integer().min(1).max(100)).default(10),
      keyword: s.single(s.string().trim().min(1).max(200)).optional(),
      kind: s.single(s.enum(["knowledge", "message"])).optional(),
      type: s.single(s.enum(["text", "image", "file", "link", "rich", "social", "choice", "form", "corpus"])).optional(),
    }),
    conversations: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      page: s.single(s.coerce.integer().min(1)).default(1),
      pageSize: s.single(s.coerce.integer().min(1).max(100)).default(10),
      path: s.single(s.string().trim().min(1).max(500)).optional(),
      locale: s.single(s.string().trim().min(1).max(35)).optional(),
      keyword: s.single(s.string().trim().min(1).max(200)).optional(),
      mark: s.single(s.enum(["pending", "useful", "spam"])).optional(),
    }),
    conversationMark: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid(),
      mark: s.enum(["pending", "useful", "spam"]),
    }),
    conversation: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      conversationId: s.single(s.string().uuid()),
    }),
    conversationDelete: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid(),
    }),
    submissionDelete: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid(),
    }),
    submissionMark: s.object({
      siteId: s.string().trim().min(1).max(64).optional(),
      id: s.string().uuid(),
      mark: s.enum(["pending", "useful", "spam"]),
    }),
    submissions: s.object({
      siteId: s.single(s.string().trim().min(1).max(64)).optional(),
      page: s.single(s.coerce.integer().min(1)).default(1),
      pageSize: s.single(s.coerce.integer().min(1).max(100)).default(10),
      messageId: s.single(s.string().trim().min(1).max(36)).optional(),
      kind: s.single(s.enum(["choice", "form"])).optional(),
      keyword: s.single(s.string().trim().min(1).max(200)).optional(),
      mark: s.single(s.enum(["pending", "useful", "spam"])).optional(),
    }),
  };
});
