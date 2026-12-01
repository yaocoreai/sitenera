export function normalizedRemarkSql(column: string) {
  const whitespace = [9, 10, 11, 12, 13, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff];
  for (let code = 0x2000; code <= 0x200a; code += 1) whitespace.push(code);
  let expr = `lower(coalesce(${column},''))`;
  for (const code of whitespace) expr = `replace(${expr}, char(${code}), ' ')`;
  for (let pass = 0; pass < 9; pass += 1) expr = `replace(${expr}, '  ', ' ')`;
  return `trim(${expr})`;
}

