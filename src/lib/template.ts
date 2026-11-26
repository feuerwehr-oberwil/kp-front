// `{key}` placeholders in a copy string, filled from `values`; a missing key becomes ''.
// Pure on purpose: lib/format re-exports it, and the «Üben» site build (src/ueben-site) imports it
// from here, without the copy catalogue lib/format pulls in.
export function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ''))
}
