/** Fill {{1}}, {{2}}... in a template preview. Used for console output and logs only. */
export function renderTemplate(preview: string, params: string[]): string {
  return preview.replace(/\{\{(\d+)\}\}/g, (_m, n: string) => params[Number(n) - 1] ?? `{{${n}}}`);
}
