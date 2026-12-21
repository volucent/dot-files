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

export function threadTitle(title: string, width: number) {
  const text = title.replace(/\s+/g, " ").trim()
  if (Bun.stringWidth(text) <= width) return text
  return fit(text, width - 1).trimEnd() + "…"
}
