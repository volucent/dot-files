// Solid's <For> keys by object identity. Keep only the previous poll, so a
// reorder moves existing rows and a change remounts just the affected row.
export function stableRows<T>(key: (row: T) => string) {
  let previous: T[] = []
  return (rows: T[]) => {
    if (Bun.deepEquals(previous, rows)) return previous
    const byKey = new Map(previous.map((row) => [key(row), row]))
    previous = rows.map((row) => {
      const old = byKey.get(key(row))
      return old && Bun.deepEquals(old, row) ? old : row
    })
    return previous
  }
}

// sliceAnsi includes a wide glyph even if only its first cell fits.
function fit(text: string, cells: number) {
  if (cells <= 0) return ""
  const prefix = Bun.sliceAnsi(text, 0, cells)
  return Bun.stringWidth(prefix) > cells ? Bun.sliceAnsi(text, 0, cells - 1) : prefix
}

// The project label shares the second line. Prefer a word boundary unless
// splitting a long identifier would leave most of the first line empty.
export function threadTitle(title: string, firstWidth: number, secondWidth: number) {
  const text = title.replace(/\s+/g, " ").trim()
  if (Bun.stringWidth(text) <= firstWidth) return [text, ""]
  const prefix = fit(text, firstWidth)
  const space = prefix.lastIndexOf(" ")
  const end = text[prefix.length] !== " " && space >= prefix.length / 2 ? space : prefix.length
  const rest = text.slice(end).trimStart()
  const second = Bun.stringWidth(rest) <= secondWidth
    ? rest
    : fit(rest, secondWidth - 1).trimEnd() + "…"
  return [prefix.slice(0, end).trimEnd(), second]
}
