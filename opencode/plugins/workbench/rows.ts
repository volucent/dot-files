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
