export const settingConditionOperators = ["eq", "neq", "in", "notIn", "truthy", "falsy"] as const;
export type SettingConditionOperator = (typeof settingConditionOperators)[number];

const settingConditionMatches = {
  eq: (current: unknown, expected: unknown) => current === expected,
  neq: (current: unknown, expected: unknown) => current !== expected,
  in: (current: unknown, expected: unknown) => Array.isArray(expected) && expected.includes(current),
  notIn: (current: unknown, expected: unknown) => Array.isArray(expected) && !expected.includes(current),
  truthy: (current: unknown) => Boolean(current),
  falsy: (current: unknown) => !current,
} satisfies Record<SettingConditionOperator, (current: unknown, expected: unknown) => boolean>;

export function settingConditionMatchesValue(operator: string, current: unknown, expected: unknown): boolean {
  return (settingConditionOperators as readonly string[]).includes(operator)
    ? settingConditionMatches[operator as SettingConditionOperator](current, expected)
    : true;
}
