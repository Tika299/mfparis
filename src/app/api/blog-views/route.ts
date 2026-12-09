import { NextResponse } from 'next/server'
import { getPayload } from 'payload'

import configPromise from '@payload-config'

function normalizePostId(value: unknown): number | null {
  const id = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())
      ? Number(value.trim())
      : NaN

  return Number.isSafeInteger(id) && id > 0 && id <= 2147483647
    ? id
    : null
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  const postId = normalizePostId(body?.postId)

  if (postId === null) {
    return NextResponse.json(
      { error: 'Invalid postId' },
      { status: 400 },
    )
  }

  const payload = await getPayload({
    config: configPromise,
  })

  // A view only changes one counter. Payload update would rewrite the entire
  // post (including its HTML) and can conflict with another concurrent view.
  const result = await payload.db.pool.query<{ view_count: string }>(
    `UPDATE posts
     SET view_count = GREATEST(COALESCE(view_count, 0), 0) + 1
     WHERE id = $1 AND status = 'published'
     RETURNING view_count`,
    [postId],
  )

  if (result.rowCount === 0) {
    return NextResponse.json(
      { error: 'Post not found' },
      { status: 404 },
    )
  }

  const viewCount = Number(result.rows[0].view_count)

  return NextResponse.json({ viewCount })
}
