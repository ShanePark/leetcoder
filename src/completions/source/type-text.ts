function normalizeType(raw: string): string {
  return raw
    .replace(/@\w+(?:\([^)]*\))?\s*/g, '')
    .replace(/\b(?:final|volatile|transient)\s+/g, '')
    .replace(/\s+/g, '')
    .replace(/\.\.\./g, '[]')
}

export function simpleTypeName(raw: string): string {
  return raw.replace(/\[\]/g, '').split('.').at(-1) ?? raw
}

export function baseType(raw: string): string {
  const normalized = normalizeType(raw).replace(/\[\]/g, '')
  const generic = normalized.indexOf('<')
  return (generic >= 0 ? normalized.slice(0, generic) : normalized).replace(/^\?extends/, '')
}

export function splitTopLevel(value: string): string[] {
  const result: string[] = []
  let start = 0
  let angle = 0
  let paren = 0
  let bracket = 0
  let quote = ''
  let escaped = false
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i]
    if (quote) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === '\'') {
      quote = char
      continue
    }
    if (char === '<') angle += 1
    else if (char === '>' && angle > 0) angle -= 1
    else if (char === '(') paren += 1
    else if (char === ')' && paren > 0) paren -= 1
    else if (char === '[') bracket += 1
    else if (char === ']' && bracket > 0) bracket -= 1
    else if (char === ',' && angle === 0 && paren === 0 && bracket === 0) {
      result.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  result.push(value.slice(start).trim())
  return result.filter(Boolean)
}
