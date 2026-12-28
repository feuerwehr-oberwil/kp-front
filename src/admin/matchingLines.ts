/** The lines that hold `query`, each under the headings it stands in; all of them without one. */
export function matchingLines(text: string, query: string): string[] {
  const lines = text.split('\n')
  const q = query.trim().toLowerCase()
  if (!q) return lines
  const indent = (line: string) => line.search(/\S|$/)
  const keep = new Set<number>()
  lines.forEach((line, i) => {
    if (!line.toLowerCase().includes(q)) return
    keep.add(i)
    let depth = indent(line)
    for (let j = i - 1; j >= 0 && depth > 0; j--) {
      if (/^\s*[\w-]+:/.test(lines[j]) && indent(lines[j]) < depth) { keep.add(j); depth = indent(lines[j]) }
    }
  })
  return lines.filter((_, i) => keep.has(i))
}
