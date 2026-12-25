import type { JavaIdentifier } from '../model'
import { maskJavaCommentsAndLiterals } from './masking'

/** Return the Java identifier under a source position, if it is code. */
export function javaIdentifierAt(source: string, position: number): JavaIdentifier | null {
  const maskedSource = maskJavaCommentsAndLiterals(source)
  let cursor = Math.max(0, Math.min(Math.trunc(position), source.length))
  if (cursor === source.length || !/[A-Za-z0-9_$]/.test(maskedSource[cursor] ?? '')) {
    cursor -= 1
  }
  if (cursor < 0 || !/[A-Za-z0-9_$]/.test(maskedSource[cursor] ?? '')) {
    return null
  }
  let from = cursor
  let to = cursor + 1
  while (from > 0 && /[A-Za-z0-9_$]/.test(maskedSource[from - 1])) from -= 1
  while (to < maskedSource.length && /[A-Za-z0-9_$]/.test(maskedSource[to])) to += 1
  const name = source.slice(from, to)
  if (!/^[A-Za-z_$]/.test(name) || maskedSource.slice(from, to) !== name) {
    return null
  }
  return { name, from, to }
}
