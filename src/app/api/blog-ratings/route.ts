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

function normalizeRating(value: unknown): number | null {
  const rating = Number(value)

  if (!Number.isFinite(rating)) {
    return null
  }

  return Math.min(5, Math.max(0.1, Math.round(rating * 10) / 10))
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  const postId = normalizePostId(body?.postId)
  const rating = normalizeRating(body?.rating)

  if (postId === null || rating === null) {
    return NextResponse.json(
      { error: 'Invalid rating payload' },
      { status: 400 },
    )
  }

  const payload = await getPayload({
    config: configPromise,
  })

  // Keep the total, count and average in one atomic statement so concurrent
  // ratings cannot overwrite each other or rewrite the post's HTML.
  const result = await payload.db.pool.query<{
    rating_average: string
    rating_count: string
    rating_total: string
  }>(
    `UPDATE posts
     SET rating_total = GREATEST(COALESCE(rating_total, 0), 0) + $2::numeric,
         rating_count = GREATEST(COALESCE(rating_count, 0), 0) + 1,
         rating_average = ROUND(
           (GREATEST(COALESCE(rating_total, 0), 0) + $2::numeric) /
           (GREATEST(COALESCE(rating_count, 0), 0) + 1),
           2
         )
     WHERE id = $1 AND status = 'published'
     RETURNING rating_average, rating_count, rating_total`,
    [postId, rating],
  )

  if (result.rowCount === 0) {
    return NextResponse.json(
      { error: 'Post not found' },
      { status: 404 },
    )
  }

  const average = Number(result.rows[0].rating_average)
  const count = Number(result.rows[0].rating_count)
  const total = Number(result.rows[0].rating_total)

  return NextResponse.json({
    average,
    count,
    total,
  })
}
