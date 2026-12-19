export function csvCell(value: string | number | boolean | null): string {
  if (value === null) return '';
  const text = String(value);
  const formulaLike = /^[\t\r ]*[=+\-@]/.test(text) || /^[\t\r]/.test(text);
  const safe = formulaLike ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
