import { defineAppFormRegistration } from "@admin/common/form/registry";
import { lazyFormControl } from "@admin/common/form/lazy-control";

export const chatFormControls = defineAppFormRegistration({
  key: "chat",
  controls: {
    "cms-chat-messages": lazyFormControl(
      async () => (await import("./components/chat-message-control")).ChatMessagesControl,
    ),
  },
});
