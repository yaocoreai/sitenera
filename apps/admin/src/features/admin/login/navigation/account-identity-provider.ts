import { defineAdminShellContextProvider } from "@admin/common/shell/definition";

function initials(title: string, description?: string) {
  const value = title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("");
  return (value || description?.slice(0, 2) || "AD").toUpperCase();
}

export const authenticationAccountProvider = defineAdminShellContextProvider({
  key: "authentication-account",
  kind: "context",
  contribute: (context) =>
    context.account
      ? [
          {
            surface: "account-identity" as const,
            identity: {
              visual: {
                type: "avatar" as const,
                src: context.account.avatarUrl,
                fallback: initials(
                  context.account.title,
                  context.account.description,
                ),
              },
              title: context.account.title,
              description: context.account.description,
            },
          },
        ]
      : [],
});
