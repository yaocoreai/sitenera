/** Parse spreadsheet clipboard/CSV/TSV text into a rectangular string grid. */
export function parseSpreadsheetText(text: string): string[][] {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const trimmed = normalized.replace(/\n+$/u, "");
  if (!trimmed) return [];
  const delimiter = detectDelimiter(trimmed);
  const rows = parseDelimitedRows(trimmed, delimiter);
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  return rows.map((row) => {
    const next = row.slice(0, width);
    while (next.length < width) next.push("");
    return next;
  });
}

/** Fit parsed rows to a fixed column width by padding or truncating cells. */
export function fitSpreadsheetRows(rows: readonly (readonly string[])[], columnCount: number): string[][] {
  if (columnCount <= 0) return [];
  return rows.map((row) => {
    const next = row.slice(0, columnCount).map((cell) => cell);
    while (next.length < columnCount) next.push("");
    return next;
  });
}

/** Serialize rows to TSV for Excel/Sheets clipboard paste. */
export function serializeSpreadsheetTsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(escapeTsvCell).join("\t")).join("\n");
}

/** Serialize rows to CSV for file export. */
export function serializeSpreadsheetCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\n");
}

function detectDelimiter(text: string): "\t" | "," {
  const firstLine = text.split("\n")[0] ?? "";
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  if (tabs > 0) return "\t";
  return ",";
}

function parseDelimitedRows(text: string, delimiter: "\t" | ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    const next = text[index + 1];
    if (inQuotes) {
      if (character === '"' && next === '"') {
        cell += '"';
        index += 1;
        continue;
      }
      if (character === '"') {
        inQuotes = false;
        continue;
      }
      cell += character;
      continue;
    }
    if (character === '"') {
      inQuotes = true;
      continue;
    }
    if (character === delimiter) {
      row.push(cell);
      cell = "";
      continue;
    }
    if (character === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += character;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

function escapeTsvCell(value: string) {
  if (/[\t\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function escapeCsvCell(value: string) {
  if (/[",\n\r\t]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}
