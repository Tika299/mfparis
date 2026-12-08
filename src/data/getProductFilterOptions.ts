import { unstable_cache } from 'next/cache'
import { getPayload } from 'payload'
import type { PostgresAdapter } from '@payloadcms/db-postgres'

import configPromise from '@payload-config'

import type { FilterFacetGroup, FilterItem } from '@/components/search-filters/search-filters.types'

const PRODUCTS_CACHE_TAG = 'products'
const BRANDS_CACHE_TAG = 'brands'
const CATEGORIES_CACHE_TAG = 'categories'
const ATTRIBUTES_CACHE_TAG = 'attributes'

type RelationshipID = string | number
type FacetCountMap = Record<string, number>
type FilterSurface = 'products' | 'categories' | 'brands' | 'search'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function getRelationshipID(value: unknown): RelationshipID | null {
  if (typeof value === 'string' || typeof value === 'number') {
    return value
  }

  if (!isRecord(value)) {
    return null
  }

  const id = value.id

  if (typeof id === 'string' || typeof id === 'number') {
    return id
  }

  return null
}

type FacetCountRow = {
  facet_type: 'brand' | 'category' | 'attribute' | 'note'
  facet_id: number
  count: number
}

async function getFacetCounts(
  db: PostgresAdapter,
  categoryIDs: string[],
): Promise<Record<FacetCountRow['facet_type'], FacetCountMap>> {
  const scopeIDs = categoryIDs.map(Number)
  if (scopeIDs.some((id) => !Number.isSafeInteger(id))) {
    throw new Error('Invalid category ID in filter scope')
  }

  // Count distinct products in PostgreSQL instead of hydrating every product
  // and its nested relationships into Node.js on each cache miss.
  const { rows } = await db.pool.query<FacetCountRow>(
    `WITH scoped_products AS MATERIALIZED (
      SELECT p.id, p.brand_id
      FROM products p
      WHERE p.status = 'published'
        AND (
          cardinality($1::integer[]) = 0
          OR EXISTS (
            SELECT 1 FROM products_rels scope
            WHERE scope.parent_id = p.id
              AND scope.path = 'categories'
              AND scope.categories_id = ANY($1::integer[])
          )
        )
    )
    SELECT 'brand' AS facet_type, p.brand_id AS facet_id, count(*)::integer AS count
    FROM scoped_products p
    WHERE p.brand_id IS NOT NULL
    GROUP BY p.brand_id
    UNION ALL
    SELECT 'category', r.categories_id, count(DISTINCT r.parent_id)::integer
    FROM products_rels r
    JOIN scoped_products p ON p.id = r.parent_id
    WHERE r.path = 'categories' AND r.categories_id IS NOT NULL
    GROUP BY r.categories_id
    UNION ALL
    SELECT 'attribute', r.attribute_values_id, count(DISTINCT r.parent_id)::integer
    FROM products_rels r
    JOIN scoped_products p ON p.id = r.parent_id
    JOIN products_product_attributes pa
      ON pa._parent_id = p.id
      AND r.path = concat('productAttributes.', pa._order - 1, '.values')
    WHERE r.attribute_values_id IS NOT NULL
    GROUP BY r.attribute_values_id
    UNION ALL
    SELECT 'note', r.fragrance_notes_id, count(DISTINCT r.parent_id)::integer
    FROM products_rels r
    JOIN scoped_products p ON p.id = r.parent_id
    WHERE r.path IN (
      'fragranceProfile.topNotes',
      'fragranceProfile.middleNotes',
      'fragranceProfile.baseNotes'
    ) AND r.fragrance_notes_id IS NOT NULL
    GROUP BY r.fragrance_notes_id`,
    [scopeIDs],
  )

  const counts: Record<FacetCountRow['facet_type'], FacetCountMap> = {
    brand: {},
    category: {},
    attribute: {},
    note: {},
  }

  for (const row of rows) {
    counts[row.facet_type][String(row.facet_id)] = Number(row.count)
  }

  return counts
}

const getFilterReferenceData = unstable_cache(
  async () => {
    const payload = await getPayload({ config: configPromise })
    return Promise.all([
      payload.find({
        collection: 'brands', depth: 0, pagination: false,
        overrideAccess: true, sort: 'name',
        select: { name: true, slug: true },
      }),
      payload.find({
        collection: 'categories', depth: 0, pagination: false,
        overrideAccess: true, sort: 'name',
        select: { name: true, slug: true },
      }),
      payload.find({
        collection: 'attributes', depth: 0, pagination: false,
        overrideAccess: true, sort: 'sortOrder',
        where: {
          and: [
            { isActive: { equals: true } },
            { filterable: { equals: true } },
          ]
        },
        select: {
          name: true, slug: true, allowsMultiple: true, description: true,
        },
      }),
      payload.find({
        collection: 'attribute-values', depth: 0, pagination: false,
        overrideAccess: true, sort: 'sortOrder',
        where: { isActive: { equals: true } },
        select: { attribute: true, label: true, slug: true },
      }),
      payload.find({
        collection: 'fragrance-notes', depth: 0, pagination: false,
        overrideAccess: true, sort: 'name',
        where: { isActive: { equals: true } },
        select: { name: true, slug: true },
      }),
      payload.find({
        collection: 'product-filter-groups',
        depth: 0,
        pagination: false,
        overrideAccess: true,
        sort: 'sortOrder',
        select: {
          label: true,
          queryKey: true,
          enabled: true,
          sortOrder: true,
          sourceType: true,
          attribute: true,
          displayType: true,
          showOn: true,
          maxOptions: true,
          collapsedByDefault: true,
        },
      }),
    ])
  },
  ['mfparis-filter-reference-v2-groups'],
  {
    revalidate: 300,
    tags: [
      'brands',
      'categories',
      'attributes',
      'attribute-values',
      'fragrance-notes',
      'product-filter-groups',
    ],
  },
)

export const getProductFilterOptions = unstable_cache(
  async (
    categoryIDs: string[] = [],
    surface: FilterSurface = 'products',
  ): Promise<{
    brands: FilterItem[]
    categories: FilterItem[]
    facets: FilterFacetGroup[]
  }> => {
    const payload = await getPayload({
      config: configPromise,
    })

    const [
      [brandsResult, categoriesResult, attributesResult,
        attributeValuesResult, fragranceNotesResult, filterGroupsResult],
      counts,
    ] = await Promise.all([
      getFilterReferenceData(),
      getFacetCounts(payload.db as unknown as PostgresAdapter, categoryIDs),
    ])

    const brandCounts = counts.brand
    const categoryCounts = counts.category
    const attributeValueCounts = counts.attribute
    const noteCounts = counts.note

    const brands: FilterItem[] = brandsResult.docs
      .map((brand) => ({
        id: brand.id,
        name: brand.name,
        slug: brand.slug,
        count: brandCounts[String(brand.id)] ?? 0,
      }))
      .filter((brand) =>
        categoryIDs.length === 0 || brand.count > 0,
      )

    const categories: FilterItem[] = categoriesResult.docs.map((category) => ({
      id: category.id,
      name: category.name,
      slug: category.slug,
      count: categoryCounts[String(category.id)] ?? 0,
    }))

    const attributeValuesByAttribute = new Map<string, FilterItem[]>()

    for (const value of attributeValuesResult.docs) {
      const attributeID = getRelationshipID(value.attribute)

      if (attributeID === null) {
        continue
      }

      const count = attributeValueCounts[String(value.id)] ?? 0

      if (count <= 0) {
        continue
      }

      const key = String(attributeID)
      const nextValues = attributeValuesByAttribute.get(key) ?? []

      nextValues.push({
        id: value.id,
        name: value.label,
        slug: value.slug,
        count,
      })

      attributeValuesByAttribute.set(key, nextValues)
    }

    type Group = (typeof filterGroupsResult.docs)[number]
    const groupsByAttribute = new Map<string, Group>()

    for (const group of filterGroupsResult.docs) {
      if (group.sourceType !== 'attribute') continue
      const id = getRelationshipID(group.attribute)
      if (id === null) continue
      const key = String(id)
      if (!groupsByAttribute.has(key)) groupsByAttribute.set(key, group)
    }

    const attributeFacets: FilterFacetGroup[] = attributesResult.docs
      .filter((attribute) => {
        const group = groupsByAttribute.get(String(attribute.id))
        if (!group) return true
        return group.enabled === true && group.showOn?.includes(surface) === true
      })
      .sort((a, b) =>
        (groupsByAttribute.get(String(a.id))?.sortOrder ?? 100) -
        (groupsByAttribute.get(String(b.id))?.sortOrder ?? 100),
      )
      .map((attribute) => {
        const group = groupsByAttribute.get(String(attribute.id))
        const items = (attributeValuesByAttribute.get(String(attribute.id)) ?? [])
          .sort((left, right) => {
            const countDiff = (right.count ?? 0) - (left.count ?? 0)
            return countDiff || left.name.localeCompare(right.name, 'vi')
          })

        return {
          key: `attr_${attribute.slug}`,
          title: group?.label || attribute.name,
          placeholder: `Chọn ${attribute.name.toLocaleLowerCase('vi')}`,
          emptyMessage: `Chưa có ${attribute.name.toLocaleLowerCase('vi')}`,
          multiple: attribute.allowsMultiple !== false,
          description: attribute.description || undefined,
          collapsedByDefault: group?.collapsedByDefault ?? true,
          items,
        }
      })
      .filter((facet) => facet.items.length > 0)

    const noteItems: FilterItem[] = fragranceNotesResult.docs
      .map((note) => ({
        id: note.id,
        name: note.name,
        slug: note.slug,
        count: noteCounts[String(note.id)] ?? 0,
      }))
      .filter((item) => (item.count ?? 0) > 0)
      .sort((left, right) => {
        const countDiff = (right.count ?? 0) - (left.count ?? 0)
        return countDiff || left.name.localeCompare(right.name, 'vi')
      })

    const facets: FilterFacetGroup[] = [
      ...attributeFacets,
      {
        key: 'note',
        title: 'Nốt hương',
        placeholder: 'Chọn nốt hương',
        emptyMessage: 'Chưa có nốt hương',
        multiple: true,
        description: 'Lọc theo hương đầu, hương giữa hoặc hương cuối.',
        items: noteItems,
      },
    ].filter((facet) => facet.items.length > 0)

    return {
      brands,
      categories,
      facets,
    }
  },
  ['mfparis-product-filter-options-v10-sql-counts'],
  {
    revalidate: 300,
    tags: [
      PRODUCTS_CACHE_TAG,
      BRANDS_CACHE_TAG,
      CATEGORIES_CACHE_TAG,
      ATTRIBUTES_CACHE_TAG,
      'attribute-values',
      'fragrance-notes',
      'product-filter-groups',
    ],
  },
)
