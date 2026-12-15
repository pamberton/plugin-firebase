/**
 * MongoDB query and aggregation operators that are not supported by
 * Cloud Firestore's MongoDB compatibility layer.
 */
export const UNSUPPORTED_FIRESTORE_MONGO_OPERATORS = ['$text', '$where', '$graphLookup'] as const

const UNSUPPORTED_OPERATOR_SET = new Set<string>(UNSUPPORTED_FIRESTORE_MONGO_OPERATORS)

const collectUnsupportedOperators = (
  value: unknown,
  found: Set<string>,
  visited: WeakSet<object>,
): void => {
  if (value === null || typeof value !== 'object') {
    return
  }
  if (value instanceof Date || value instanceof RegExp) {
    return
  }
  if (visited.has(value)) {
    return
  }
  visited.add(value)

  if (Array.isArray(value)) {
    for (const item of value) {
      collectUnsupportedOperators(item, found, visited)
    }
    return
  }

  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (UNSUPPORTED_OPERATOR_SET.has(key)) {
      found.add(key)
    }
    collectUnsupportedOperators(nested, found, visited)
  }
}

/**
 * Recursively inspects a MongoDB query object or aggregation pipeline and returns
 * any unique unsupported Firestore Enterprise MongoDB compatibility operators found.
 */
export function findUnsupportedFirestoreOperators(query: unknown): string[] {
  const found = new Set<string>()
  collectUnsupportedOperators(query, found, new WeakSet<object>())
  return Array.from(found)
}

/**
 * Validates that a MongoDB query or aggregation pipeline does not use operators
 * unsupported by Cloud Firestore Enterprise MongoDB compatibility (`$text`, `$where`, `$graphLookup`).
 * Returns the original query unchanged when valid, or throws an explanatory Error.
 */
export function assertFirestoreCompatibleQuery<T>(query: T): T {
  const unsupported = findUnsupportedFirestoreOperators(query)
  if (unsupported.length > 0) {
    throw new Error(
      `Unsupported Firestore Enterprise MongoDB compatibility operator(s): ${unsupported.join(', ')}. ` +
        'Use standard indexed queries or Firestore native search instead.',
    )
  }
  return query
}
