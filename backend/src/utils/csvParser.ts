
export type CsvRow = {
  rowNumber: number;
  values: Record<string, string>;
};

export type ParsedCsv = {
  headers: string[];
  rows: CsvRow[];
};

export function parseCsv(content: string): ParsedCsv {
  const input = content.replace(/^\uFEFF/, '');

  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];

    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }

      continue;
    }

    if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ',') {
      record.push(field.trim());
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input.charAt(i + 1) === '\n') {
        i += 1;
      }

      record.push(field.trim());
      field = '';

      if (record.some((value) => value.length > 0)) {
        records.push(record);
      }

      record = [];
    } else {
      field += char;
    }
  }

  if (quoted) {
    throw new Error('CSV contains an unclosed quoted field.');
  }

  record.push(field.trim());

  if (record.some((value) => value.length > 0)) {
    records.push(record);
  }

  if (records.length < 2) {
    throw new Error(
      'CSV must contain a header row and at least one data row.',
    );
  }

  const headerRecord = records[0];

  if (!headerRecord) {
    throw new Error('CSV header row is missing.');
  }

  const headers = headerRecord.map((header) =>
    header.trim().toLowerCase(),
  );

  if (headers.some((header) => !header)) {
    throw new Error('CSV contains an empty column heading.');
  }

  if (new Set(headers).size !== headers.length) {
    throw new Error('CSV contains duplicate column headings.');
  }

  const rows = records.slice(1).map((values, index) => {
    if (values.length !== headers.length) {
      throw new Error(
        `CSV row ${index + 2} has ${values.length} columns; expected ${headers.length}.`,
      );
    }

    return {
      rowNumber: index + 2,
      values: Object.fromEntries(
        headers.map((header, columnIndex) => [
          header,
          values[columnIndex] ?? '',
        ]),
      ),
    };
  });

  if (rows.length > 1000) {
    throw new Error('CSV cannot contain more than 1,000 data rows.');
  }

  return { headers, rows };
}
