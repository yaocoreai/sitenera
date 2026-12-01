export type MessageValues = Readonly<Record<string, string | number>>;

export function fill(message: string, values: MessageValues | undefined) {
  if (!values) return message;
  return message.replace(/\{(\w+)\}/g, (token, name: string) => {
    const value = values[name];
    return value === undefined ? token : String(value);
  });
}

export type Message = string | Readonly<{ id: string; values?: MessageValues }>;
