export type HeaderMap = Headers | Record<string, unknown>

export interface ReadHeaderOptions {
  /**
   * When an object-style header value is an array, join entries with this separator
   * instead of returning the first string entry.
   */
  joinArrayWith?: string
}

/**
 * Reads an HTTP header case-insensitively from either a Fetch `Headers` instance
 * (or `.get()`-compatible mock) or a plain header record.
 */
export function readHeader(
  headers: HeaderMap | null | undefined,
  name: string,
  options?: ReadHeaderOptions,
): string | undefined {
  if (!headers) {
    return undefined
  }

  if (typeof (headers as Headers).get === 'function') {
    const headerApi = headers as Headers
    return (
      headerApi.get(name) ??
      headerApi.get(name.toLowerCase()) ??
      headerApi.get(name.toUpperCase()) ??
      undefined
    )
  }

  if (typeof headers === 'object') {
    const lowerName = name.toLowerCase()
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() !== lowerName) {
        continue
      }
      if (typeof value === 'string') {
        return value || undefined
      }
      if (Array.isArray(value)) {
        const parts = value.filter((item): item is string => typeof item === 'string')
        if (parts.length === 0) {
          return undefined
        }
        return options?.joinArrayWith !== undefined ? parts.join(options.joinArrayWith) : parts[0]
      }
    }
  }

  return undefined
}
