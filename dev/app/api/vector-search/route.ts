import { queryNearestVectors } from '@pamberton/plugin-firebase/firestore'
import { createHash } from 'node:crypto'

const deterministicDemoEmbed = (text: string): Promise<number[]> => {
  const hash = createHash('sha256').update(text).digest()
  return Promise.resolve(Array.from({ length: 16 }, (_, idx) => (hash[idx] ?? 0) / 255))
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    limit?: number
    query?: string
  }
  const queryText = body.query || 'hello world'

  const matches = await queryNearestVectors({
    collectionPath: 'posts_vectors',
    embed: deterministicDemoEmbed,
    limit: body.limit ?? 5,
    queryText,
  })

  return Response.json({
    matches,
    query: queryText,
  })
}
