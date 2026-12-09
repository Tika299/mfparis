import type { Metadata } from 'next'
import type { Where } from 'payload'
import type { JSX } from 'react'
import FragranceProfile from '@/components/product/FragranceProfile'
import '@/styles/prose.css'
import '@/styles/carousel-overrides.css'
import configPromise from '@payload-config'
import {
  ChevronRight,
  Info,
  ShieldCheck,
  Star,
  Truck,
  UserCheck,
} from 'lucide-react'
import { unstable_cache } from 'next/cache'
import Link from 'next/link'
import {
  notFound,
  permanentRedirect,
  RedirectType,
} from 'next/navigation'
import { getPayload, type Payload } from 'payload'
import { cache } from 'react'

import { ProductGallery } from '@/components/ProductGallery'
import { ProductPurchase } from '@/components/ProductPurchase'
import {
  ProductQuickNav,
  ProductRichTextContent,
} from '@/components/ProductQuickNav'
import { RelatedProducts } from '@/components/RelatedProducts'
import { buildRelatedItemListSchema } from '@/lib/structured-data'
import type {
  Brand,
  Category,
  Media,
  Product,
} from '@/payload-types'
import { SITE_ORIGIN } from '@/utilities/seo'
import {
  ProductReviews,
  type ProductReviewItem,
} from '@/components/product/ProductReviews'
import { applyInternalLinksForRender } from '@/lib/internal-links/applyInternalLinks'
import { getInternalLinkingConfig } from '@/lib/internal-links/getInternalLinkingConfig'
import { createProductRenderTimer } from '@/lib/performance/productRenderTimer'
import {
  getMetadataTitle,
  getSeoCanonical,
  getSeoFollowValue,
  getSeoIndexValue,
  getSeoMedia,
  getSeoText,
} from '@/utilities/metadataSeo'

export const revalidate = 300
export const dynamicParams = true

const PRODUCT_ROUTE_PREFIX = '/products'
const PRODUCT_REVALIDATE_SECONDS = 300
// Recommendation cards are refreshed by the product, brand, and category tags.
const RECOMMENDATION_REVALIDATE_SECONDS = 3600
const DEFAULT_RELATED_PRODUCTS_LIMIT = 10
const DISCONTINUED_RELATED_PRODUCTS_LIMIT = 4
const MAX_REDIRECT_HOPS = 5

const PRODUCTS_CACHE_TAG = 'products'
const BRANDS_CACHE_TAG = 'brands'
const CATEGORIES_CACHE_TAG = 'categories'
const REVIEWS_CACHE_TAG = 'reviews'
const APPROVED_REVIEWS_LIMIT = 20

type ProductPageProps = Readonly<{
  params: Promise<{
    slug: string
  }>
}>

type ProductSeoStatus =
  | 'active'
  | 'temporarily_out_of_stock'
  | 'discontinued_keep_page'
  | 'discontinued_redirect'

type RelationshipID = number | string

type ProductMetadataContent = Readonly<{
  description: string
  title: string
}>

type ProductSchemaAvailability =
  | 'Discontinued'
  | 'InStock'
  | 'OutOfStock'

type OpenGraphImageData = Readonly<{
  url: string
  width?: number
  height?: number
}>

type ProductFaqItem = Readonly<{
  question: string
  answer: string
}>

type ProductBreadcrumbItem = Readonly<{
  name: string
  url: string
}>

function isRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isRelationshipID(
  value: unknown,
): value is RelationshipID {
  return (
    typeof value === 'number' ||
    typeof value === 'string'
  )
}

function getRelationshipID(
  value: unknown,
): RelationshipID | null {
  if (isRelationshipID(value)) {
    return value
  }

  if (!isRecord(value)) {
    return null
  }

  const id = value.id

  return isRelationshipID(id) ? id : null
}

function isPopulatedBrand(
  value: unknown,
): value is Brand {
  return (
    isRecord(value) &&
    isRelationshipID(value.id) &&
    typeof value.name === 'string' &&
    typeof value.slug === 'string'
  )
}

function isPopulatedCategory(
  value: unknown,
): value is Category {
  return (
    isRecord(value) &&
    isRelationshipID(value.id) &&
    typeof value.name === 'string' &&
    typeof value.slug === 'string'
  )
}

function isPopulatedMedia(
  value: unknown,
): value is Media {
  return (
    isRecord(value) &&
    isRelationshipID(value.id)
  )
}

function getProductBrand(
  product: Product,
): Brand | null {
  return isPopulatedBrand(product.brand)
    ? product.brand
    : null
}

function getProductCategories(
  product: Product,
): Category[] {
  if (!Array.isArray(product.categories)) {
    return []
  }

  return product.categories.filter(isPopulatedCategory)
}

function getCategoryParent(
  category: Category,
): Category | null {
  return isPopulatedCategory(category.parent)
    ? category.parent
    : null
}

function getCategoryDepth(
  category: Category,
): number {
  let depth = 0
  let currentCategory = getCategoryParent(category)
  const visitedIDs = new Set<RelationshipID>([
    category.id,
  ])

  while (
    currentCategory &&
    !visitedIDs.has(currentCategory.id)
  ) {
    depth += 1
    visitedIDs.add(currentCategory.id)
    currentCategory =
      getCategoryParent(currentCategory)
  }

  return depth
}

function getPrimaryBreadcrumbCategory(
  product: Product,
): Category | null {
  const currentCategories =
    getProductCategories(product)

  if (!currentCategories.length) {
    return null
  }

  return [...currentCategories].sort(
    (leftCategory, rightCategory) => {
      const depthDelta =
        getCategoryDepth(rightCategory) -
        getCategoryDepth(leftCategory)

      if (depthDelta !== 0) {
        return depthDelta
      }

      return leftCategory.name.localeCompare(
        rightCategory.name,
        'vi',
      )
    },
  )[0]
}

function getCategoryTrail(
  category: Category,
): Category[] {
  const trail: Category[] = []
  let currentCategory: Category | null = category
  const visitedIDs = new Set<RelationshipID>()

  while (
    currentCategory &&
    !visitedIDs.has(currentCategory.id)
  ) {
    trail.unshift(currentCategory)
    visitedIDs.add(currentCategory.id)
    currentCategory =
      getCategoryParent(currentCategory)
  }

  return trail
}

function getProductCategoryBreadcrumbItems(
  product: Product,
): ProductBreadcrumbItem[] {
  const primaryCategory =
    getPrimaryBreadcrumbCategory(product)

  if (!primaryCategory) {
    return []
  }

  return getCategoryTrail(primaryCategory).map(
    (category) => ({
      name: category.name,
      url: `/categories/${category.slug}`,
    }),
  )
}

function getProductCategoryIDs(
  product: Product,
): RelationshipID[] {
  if (!Array.isArray(product.categories)) {
    return []
  }

  const categoryIDs = product.categories
    .map((category) => getRelationshipID(category))
    .filter(
      (
        categoryID,
      ): categoryID is RelationshipID =>
        categoryID !== null,
    )

  return [...new Set(categoryIDs)]
}

function normalizeSlug(
  value: string,
): string | null {
  let decodedValue: string

  try {
    decodedValue = decodeURIComponent(value)
  } catch {
    return null
  }

  const normalizedValue = decodedValue
    .trim()
    .toLowerCase()
    .replace(/^\/+/gu, '')
    .replace(/\/+$/gu, '')

  if (
    normalizedValue.length === 0 ||
    normalizedValue.length > 200 ||
    normalizedValue.includes('/')
  ) {
    return null
  }

  return normalizedValue
}

function getProductSeoStatus(
  product: Product,
): ProductSeoStatus {
  const seoStatus: unknown = product.seoStatus

  if (
    seoStatus === 'active' ||
    seoStatus === 'temporarily_out_of_stock' ||
    seoStatus === 'discontinued_keep_page' ||
    seoStatus === 'discontinued_redirect'
  ) {
    return seoStatus
  }

  return 'active'
}

function getPlainText(
  value: unknown,
): string | null {
  if (typeof value !== 'string') {
    return null
  }

  const normalizedValue = value
    .replace(/<[^>]*>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()

  return normalizedValue || null
}

function truncateText(
  value: string,
  maximumLength: number,
): string {
  if (value.length <= maximumLength) {
    return value
  }

  return `${value
    .slice(0, maximumLength - 1)
    .trim()}…`
}

function getProductDescription(
  product: Product,
): string {
  const seoDescription = getPlainText(
    product.seoDescription,
  )

  if (seoDescription) {
    return truncateText(seoDescription, 160)
  }

  const shortDescription = getPlainText(
    product.shortDescription,
  )

  if (shortDescription) {
    return truncateText(shortDescription, 160)
  }

  return `Khám phá ${product.title} chính hãng tại MF PARIS. Thông tin sản phẩm minh bạch, tư vấn chuyên nghiệp và giao hàng toàn quốc.`
}

function getProductMetadataContent(
  product: Product,
): ProductMetadataContent {
  const seoTitle = getPlainText(
    getSeoText(product, 'metaTitle') ||
    product.seoTitle,
  )
  const seoDescription = getPlainText(
    getSeoText(product, 'metaDescription') ||
    product.seoDescription,
  )

  return {
    title: seoTitle || `${product.title} Chính Hãng`,
    description:
      seoDescription ||
      getProductDescription(product),
  }
}

function getAbsoluteUrl(pathname: string): string {
  return new URL(pathname, SITE_ORIGIN).toString()
}

function getProductPath(slug: string): string {
  return `${PRODUCT_ROUTE_PREFIX}/${slug}`
}

function getProductCanonicalUrl(
  slug: string,
): string {
  return getAbsoluteUrl(getProductPath(slug))
}

function getMediaUrl(
  value: unknown,
): string | null {
  if (!isRecord(value)) {
    return null
  }

  const url = value.url

  if (
    typeof url !== 'string' ||
    url.trim().length === 0
  ) {
    return null
  }

  try {
    return new URL(url, SITE_ORIGIN).toString()
  } catch {
    return null
  }
}

function getProductOpenGraphImageData(
  product: Product,
): OpenGraphImageData | null {
  const firstImage = product.images?.[0]?.image

  if (!isPopulatedMedia(firstImage)) {
    return null
  }

  const candidate =
    firstImage.sizes?.heroDesktop?.url
      ? {
        url: firstImage.sizes.heroDesktop.url,
        width:
          firstImage.sizes.heroDesktop.width ?? undefined,
        height:
          firstImage.sizes.heroDesktop.height ?? undefined,
      }
      : firstImage.sizes?.card?.url
        ? {
          url: firstImage.sizes.card.url,
          width: firstImage.sizes.card.width ?? undefined,
          height: firstImage.sizes.card.height ?? undefined,
        }
        : firstImage.url
          ? {
            url: firstImage.url,
            width: firstImage.width ?? undefined,
            height: firstImage.height ?? undefined,
          }
          : null

  if (!candidate?.url) {
    return null
  }

  try {
    return {
      url: new URL(
        candidate.url,
        SITE_ORIGIN,
      ).toString(),
      width: candidate.width,
      height: candidate.height,
    }
  } catch {
    return null
  }
}

function getSchemaAvailability(
  seoStatus: ProductSeoStatus,
): ProductSchemaAvailability {
  if (seoStatus === 'temporarily_out_of_stock') {
    return 'OutOfStock'
  }

  if (seoStatus === 'discontinued_keep_page') {
    return 'Discontinued'
  }

  return 'InStock'
}

const productDetailSelect = {
  id: true,
  title: true,
  slug: true,
  sku: true,
  gtin: true,
  mpn: true,
  brand: true,
  categories: true,
  productType: true,
  price: true,
  images: true,
  shortDescription: true,
  specifications: true,
  productAttributes: true,
  fragranceProfile: true,
  variants: true,
  description: true,
  seoTitle: true,
  seoDescription: true,
  faq: true,
  seo: true,
  seoStatus: true,
  relatedProduct: true,
  status: true,
  displayLocation: true,
  averageRating: true,
  reviewCount: true,
  internalLinking: true,
  createdAt: true,
  updatedAt: true,
} as const

const getProductBySlug = cache(
  async (slug: string): Promise<Product | null> => {
    const cachedQuery = unstable_cache(
      async (): Promise<Product | null> => {
        const shouldLogQueryPerf =
          process.env.DEBUG_PRODUCT_PERF === 'true' &&
          process.env.DEBUG_PRODUCT_PERF_SLUG === slug
        const startedAt = shouldLogQueryPerf ? performance.now() : 0
        const payload = await getPayload({
          config: configPromise,
        })
        const payloadReadyAt = shouldLogQueryPerf ? performance.now() : 0

        const result = await payload.find({
          collection: 'products',
          depth: 2,
          limit: 1,
          pagination: false,
          overrideAccess: true,
          select: productDetailSelect,
          where: {
            and: [
              {
                slug: {
                  equals: slug,
                },
              },
              {
                status: {
                  equals: 'published',
                },
              },
            ],
          },
        })

        if (shouldLogQueryPerf) {
          const finishedAt = performance.now()
          console.info('[PRODUCT QUERY PERF]', JSON.stringify({
            slug,
            payloadInitMs: Math.round(payloadReadyAt - startedAt),
            payloadFindMs: Math.round(finishedAt - payloadReadyAt),
            totalMs: Math.round(finishedAt - startedAt),
            found: result.docs.length > 0,
          }))
        }

        return result.docs[0] ?? null
      },
      [
        'mfparis-product-detail-v4',
        slug,
      ],
      {
        revalidate: PRODUCT_REVALIDATE_SECONDS,
        tags: [
          PRODUCTS_CACHE_TAG,
          `product:${slug}`,
        ],
      },
    )

    return cachedQuery()
  },
)

const getProductByID = cache(
  async (
    id: RelationshipID,
  ): Promise<Product | null> => {
    const normalizedID = String(id)

    const cachedQuery = unstable_cache(
      async (): Promise<Product | null> => {
        const payload = await getPayload({
          config: configPromise,
        })

        try {
          const product = await payload.findByID({
            collection: 'products',
            id,
            depth: 2,
            overrideAccess: true,
          })

          if (product.status !== 'published') {
            return null
          }

          return product
        } catch {
          return null
        }
      },
      [
        'mfparis-product-by-id-v3',
        normalizedID,
      ],
      {
        revalidate: PRODUCT_REVALIDATE_SECONDS,
        tags: [
          PRODUCTS_CACHE_TAG,
          `product-id:${normalizedID}`,
        ],
      },
    )

    return cachedQuery()
  },
)

async function resolveRedirectTargetProduct(
  sourceProduct: Product,
): Promise<Product | null> {
  const visitedProductIDs = new Set<string>()

  visitedProductIDs.add(String(sourceProduct.id))

  let relatedProductValue: unknown =
    sourceProduct.relatedProduct

  for (
    let hop = 0;
    hop < MAX_REDIRECT_HOPS;
    hop += 1
  ) {
    const relatedProductID =
      getRelationshipID(relatedProductValue)

    if (relatedProductID === null) {
      return null
    }

    const normalizedRelatedProductID =
      String(relatedProductID)

    if (
      visitedProductIDs.has(
        normalizedRelatedProductID,
      )
    ) {
      return null
    }

    visitedProductIDs.add(
      normalizedRelatedProductID,
    )

    const relatedProduct =
      await getProductByID(relatedProductID)

    if (
      !relatedProduct ||
      !relatedProduct.slug ||
      relatedProduct.slug === sourceProduct.slug
    ) {
      return null
    }

    const relatedSeoStatus =
      getProductSeoStatus(relatedProduct)

    if (
      relatedSeoStatus === 'active' ||
      relatedSeoStatus ===
      'temporarily_out_of_stock'
    ) {
      return relatedProduct
    }

    if (
      relatedSeoStatus !==
      'discontinued_redirect'
    ) {
      return null
    }

    relatedProductValue =
      relatedProduct.relatedProduct
  }

  return null
}

async function enforceProductLifecycleRedirect(
  product: Product,
): Promise<void> {
  if (
    getProductSeoStatus(product) !==
    'discontinued_redirect'
  ) {
    return
  }

  const redirectTarget =
    await resolveRedirectTargetProduct(product)

  if (!redirectTarget?.slug) {
    notFound()
  }

  permanentRedirect(
    getProductPath(redirectTarget.slug),
    RedirectType.replace,
  )
}

function buildBaseRelatedProductConditions(
  productID: RelationshipID,
): Where[] {
  return [
    {
      id: {
        not_equals: productID,
      },
    },
    {
      status: {
        equals: 'published',
      },
    },
    {
      or: [
        {
          seoStatus: {
            equals: 'active',
          },
        },
        {
          seoStatus: {
            equals:
              'temporarily_out_of_stock',
          },
        },
        {
          seoStatus: {
            exists: false,
          },
        },
      ],
    },
  ]
}

function buildSameBrandProductsWhere(
  productID: RelationshipID,
  brandID: RelationshipID,
): Where {
  return {
    and: [
      ...buildBaseRelatedProductConditions(productID),
      {
        brand: {
          equals: brandID,
        },
      },
    ],
  }
}

function buildCategoryRelatedProductsWhere(
  productID: RelationshipID,
  brandID: RelationshipID | null,
  categoryIDsCsv: string,
  excludeSameBrand: boolean,
): Where {
  const andConditions =
    buildBaseRelatedProductConditions(productID)

  if (categoryIDsCsv.length > 0) {
    andConditions.push({
      categories: {
        in: categoryIDsCsv,
      },
    })
  }

  if (excludeSameBrand && brandID !== null) {
    andConditions.push({
      brand: {
        not_equals: brandID,
      },
    })
  }

  return {
    and: andConditions,
  }
}

function getProductAttributeSignatureSet(
  product: Product,
): Set<string> {
  const signatures = new Set<string>()

  if (!Array.isArray(product.productAttributes)) {
    return signatures
  }

  for (const item of product.productAttributes) {
    const attributeID = getRelationshipID(item.attribute)

    if (attributeID !== null) {
      signatures.add(`attribute:${attributeID}`)
    }

    if (Array.isArray(item.values)) {
      for (const value of item.values) {
        const valueID = getRelationshipID(value)

        if (valueID !== null) {
          signatures.add(`value:${valueID}`)
        }
      }
    }

    if (
      attributeID !== null &&
      typeof item.numericValue === 'number' &&
      Number.isFinite(item.numericValue)
    ) {
      signatures.add(
        `numeric:${attributeID}:${item.numericValue}`,
      )
    }

    if (
      attributeID !== null &&
      typeof item.booleanValue === 'boolean'
    ) {
      signatures.add(
        `boolean:${attributeID}:${item.booleanValue}`,
      )
    }

    const textValue =
      typeof item.textValue === 'string'
        ? item.textValue.trim().toLowerCase()
        : ''

    if (attributeID !== null && textValue) {
      signatures.add(`text:${attributeID}:${textValue}`)
    }
  }

  return signatures
}

function getProductAttributeSignaturesCsv(
  product: Product,
): string {
  return Array.from(getProductAttributeSignatureSet(product))
    .sort((left, right) => left.localeCompare(right))
    .join(',')
}

function getProductRelevancePrice(product: Product): number | null {
  if (
    product.productType === 'variable' &&
    Array.isArray(product.variants)
  ) {
    const prices = product.variants
      .filter((variant) => variant?.isActive !== false)
      .map((variant) =>
        getEffectivePrice(
          variant.basePrice,
          variant.salePrice,
        ),
      )
      .filter(
        (price): price is number =>
          typeof price === 'number' &&
          Number.isFinite(price) &&
          price > 0,
      )

    return prices.length > 0 ? Math.min(...prices) : null
  }

  return getEffectivePrice(
    product.price?.basePrice,
    product.price?.salePrice,
  )
}

function getProductStockScore(product: Product): number {
  if (
    product.productType === 'variable' &&
    Array.isArray(product.variants)
  ) {
    const stock = product.variants
      .filter((variant) => variant?.isActive !== false)
      .reduce(
        (total, variant) =>
          total + Number(variant?.stock || 0),
        0,
      )

    return stock > 0 ? 12 : -12
  }

  return Number(product.price?.stock || 0) > 0 ? 12 : -12
}

function getAttributeOverlapScore(
  candidate: Product,
  sourceAttributeSignatureSet: Set<string>,
): number {
  if (sourceAttributeSignatureSet.size === 0) {
    return 0
  }

  let score = 0

  for (const signature of getProductAttributeSignatureSet(candidate)) {
    if (!sourceAttributeSignatureSet.has(signature)) {
      continue
    }

    score += signature.startsWith('value:')
      ? 28
      : signature.startsWith('attribute:')
        ? 8
        : 16
  }

  return score
}

function getPriceProximityScore(
  candidatePrice: number | null,
  sourcePrice: number | null,
): number {
  if (!candidatePrice || !sourcePrice) {
    return 0
  }

  const ratioDistance = Math.abs(
    Math.log(candidatePrice / sourcePrice),
  )

  return Math.max(0, 24 - ratioDistance * 24)
}

function getComparableTimestamp(
  value: string | null | undefined,
): number {
  if (!value) {
    return 0
  }

  const timestamp = Date.parse(value)

  return Number.isFinite(timestamp) ? timestamp : 0
}

function getRelatedProductScore(
  candidate: Product,
  brandID: RelationshipID | null,
  categoryIDSet: Set<string>,
  sourceAttributeSignatureSet: Set<string>,
  sourcePrice: number | null,
  mode: 'same-brand' | 'category-related',
): number {
  let score = 0
  const candidateBrandID = getRelationshipID(
    candidate.brand,
  )

  if (
    brandID !== null &&
    candidateBrandID !== null &&
    String(candidateBrandID) === String(brandID)
  ) {
    score += mode === 'same-brand' ? 120 : 20
  }

  const categoryOverlap = getProductCategoryIDs(
    candidate,
  ).filter((categoryID) =>
    categoryIDSet.has(String(categoryID)),
  ).length

  score += categoryOverlap * (mode === 'same-brand' ? 70 : 90)
  score += getAttributeOverlapScore(
    candidate,
    sourceAttributeSignatureSet,
  )
  score += getPriceProximityScore(
    getProductRelevancePrice(candidate),
    sourcePrice,
  )
  score += getProductStockScore(candidate)

  if (
    typeof candidate.averageRating === 'number' &&
    Number.isFinite(candidate.averageRating)
  ) {
    score += Math.min(5, candidate.averageRating) * 2
  }

  return score
}

const relatedCandidateSelect = {
  id: true,
  title: true,
  slug: true,
  seoStatus: true,
  brand: true,
  price: true,
  averageRating: true,
  categories: true,
  productAttributes: true,
  createdAt: true,
  updatedAt: true,
  productType: true,
  variants: {
    basePrice: true,
    salePrice: true,
    stock: true,
    isActive: true,
  },
} as const

const relatedProductCardSelect = {
  id: true,
  title: true,
  slug: true,
  sku: true,
  brand: true,
  price: true,
  images: true,
  averageRating: true,
  reviewCount: true,
  status: true,
  seoStatus: true,
  createdAt: true,
  updatedAt: true,
  productType: true,
  variants: {
    id: true,
    name: true,
    sku: true,
    basePrice: true,
    salePrice: true,
    stock: true,
    isActive: true,
    isDefault: true,
    image: true,
  },
  displayLocation: true,
} as const

async function loadRankedRelatedProducts(
  payload: Payload,
  rankedCandidates: Product[],
): Promise<Product[]> {
  if (rankedCandidates.length === 0) {
    return []
  }

  const rankedIDs = rankedCandidates.map((candidate) => candidate.id)
  const result = await payload.find({
    collection: 'products',
    depth: 1,
    limit: rankedIDs.length,
    pagination: false,
    overrideAccess: true,
    where: {
      id: { in: rankedIDs },
    },
    select: relatedProductCardSelect,
  })
  const productsByID = new Map(
    result.docs.map((product) => [String(product.id), product]),
  )

  return rankedIDs
    .map((id) => productsByID.get(String(id)))
    .filter((product): product is Product => product !== undefined)
    .map(toCachedRelatedProduct)
}

function toCachedRelatedProduct(product: Product): Product {
  return {
    id: product.id,
    seoStatus: product.seoStatus,
    title: product.title,
    slug: product.slug,
    sku: product.sku,
    brand: product.brand,
    price: product.price,
    images: product.images?.slice(0, 1),
    averageRating: product.averageRating,
    reviewCount: product.reviewCount,
    status: product.status,
    productType: product.productType,
    variants: product.variants,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
    displayLocation: product.displayLocation,
  }
}

const sortRelatedCandidates = (
  candidates: Product[],
  brandID: RelationshipID | null,
  categoryIDsCsv: string,
  sourceAttributeSignaturesCsv: string,
  sourcePrice: number | null,
  mode: 'same-brand' | 'category-related',
  limit: number,
): Product[] => {
  const categoryIDSet = new Set(
    categoryIDsCsv
      .split(',')
      .map((categoryID) => categoryID.trim())
      .filter(Boolean),
  )
  const sourceAttributeSignatureSet = new Set(
    sourceAttributeSignaturesCsv
      .split(',')
      .map((signature) => signature.trim())
      .filter(Boolean),
  )

  return candidates
    .map((candidate) => ({
      candidate,
      score: getRelatedProductScore(
        candidate,
        brandID,
        categoryIDSet,
        sourceAttributeSignatureSet,
        sourcePrice,
        mode,
      ),
    }))
    .sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score
      }

      return (
        getComparableTimestamp(
          right.candidate.updatedAt ||
          right.candidate.createdAt,
        ) -
        getComparableTimestamp(
          left.candidate.updatedAt ||
          left.candidate.createdAt,
        )
      )
    })
    .slice(0, limit)
    .map(({ candidate }) => candidate)
}

const getSameBrandProducts = unstable_cache(
  async (
    productID: RelationshipID,
    productSlug: string,
    brandID: RelationshipID,
    categoryIDsCsv: string,
    sourceAttributeSignaturesCsv: string,
    sourcePrice: number | null,
    limit: number,
  ): Promise<Product[]> => {
    const shouldLogQueryPerf =
      process.env.DEBUG_PRODUCT_PERF === 'true' &&
      process.env.DEBUG_PRODUCT_PERF_SLUG === productSlug
    const payload = await getPayload({
      config: configPromise,
    })

    const queryStartedAt = shouldLogQueryPerf ? performance.now() : 0
    const result = await payload.find({
      collection: 'products',
      depth: 0,
      limit: Math.max(limit * 4, 24),
      pagination: false,
      overrideAccess: true,
      sort: '-createdAt',
      where: buildSameBrandProductsWhere(
        productID,
        brandID,
      ),
      select: relatedCandidateSelect,
    })
    const queryFinishedAt = shouldLogQueryPerf ? performance.now() : 0

    const rankedCandidates = sortRelatedCandidates(
      result.docs,
      brandID,
      categoryIDsCsv,
      sourceAttributeSignaturesCsv,
      sourcePrice,
      'same-brand',
      limit,
    )
    const rankFinishedAt = shouldLogQueryPerf ? performance.now() : 0
    const products = await loadRankedRelatedProducts(payload, rankedCandidates)

    if (shouldLogQueryPerf) {
      console.info('[PRODUCT RECOMMENDATION QUERY PERF]', JSON.stringify({
        slug: productSlug,
        group: 'same-brand',
        candidates: result.docs.length,
        payloadFindMs: Math.round(queryFinishedAt - queryStartedAt),
        rankMs: Math.round(rankFinishedAt - queryFinishedAt),
        hydrateMs: Math.round(performance.now() - rankFinishedAt),
      }))
    }

    return products
  },
  ['mfparis-same-brand-products-v3'],
  {
    revalidate: RECOMMENDATION_REVALIDATE_SECONDS,
    tags: [
      PRODUCTS_CACHE_TAG,
      BRANDS_CACHE_TAG,
      CATEGORIES_CACHE_TAG,
    ],
  },
)

const getCategoryRelatedProducts = unstable_cache(
  async (
    productID: RelationshipID,
    productSlug: string,
    brandID: RelationshipID | null,
    categoryIDsCsv: string,
    sourceAttributeSignaturesCsv: string,
    sourcePrice: number | null,
    excludedIDsCsv: string,
    excludeSameBrand: boolean,
    limit: number,
  ): Promise<Product[]> => {
    const shouldLogQueryPerf =
      process.env.DEBUG_PRODUCT_PERF === 'true' &&
      process.env.DEBUG_PRODUCT_PERF_SLUG === productSlug
    const payload = await getPayload({
      config: configPromise,
    })

    const queryStartedAt = shouldLogQueryPerf ? performance.now() : 0
    const result = await payload.find({
      collection: 'products',
      depth: 0,
      limit: Math.max(limit * 6, 36),
      pagination: false,
      overrideAccess: true,
      sort: '-createdAt',
      where: buildCategoryRelatedProductsWhere(
        productID,
        brandID,
        categoryIDsCsv,
        excludeSameBrand,
      ),
      select: relatedCandidateSelect,
    })
    const queryFinishedAt = shouldLogQueryPerf ? performance.now() : 0

    const excludedIDSet = new Set(
      excludedIDsCsv
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean),
    )

    const rankedCandidates = sortRelatedCandidates(
      result.docs.filter(
        (candidate) => !excludedIDSet.has(String(candidate.id)),
      ),
      brandID,
      categoryIDsCsv,
      sourceAttributeSignaturesCsv,
      sourcePrice,
      'category-related',
      limit,
    )
    const rankFinishedAt = shouldLogQueryPerf ? performance.now() : 0
    const products = await loadRankedRelatedProducts(payload, rankedCandidates)

    if (shouldLogQueryPerf) {
      console.info('[PRODUCT RECOMMENDATION QUERY PERF]', JSON.stringify({
        slug: productSlug,
        group: excludeSameBrand ? 'other-brand' : 'category-fallback',
        candidates: result.docs.length,
        payloadFindMs: Math.round(queryFinishedAt - queryStartedAt),
        rankMs: Math.round(rankFinishedAt - queryFinishedAt),
        hydrateMs: Math.round(performance.now() - rankFinishedAt),
      }))
    }

    return products
  },
  ['mfparis-category-related-products-v3'],
  {
    revalidate: RECOMMENDATION_REVALIDATE_SECONDS,
    tags: [
      PRODUCTS_CACHE_TAG,
      BRANDS_CACHE_TAG,
      CATEGORIES_CACHE_TAG,
    ],
  },
)

async function loadSameBrandRelatedProducts(
  product: Product,
  limit: number,
): Promise<Product[]> {
  const brandID = getRelationshipID(
    product.brand,
  )

  if (brandID === null) {
    return []
  }

  const categoryIDsCsv = getProductCategoryIDs(
    product,
  )
    .map(String)
    .sort((left, right) =>
      left.localeCompare(right),
    )
    .join(',')

  return getSameBrandProducts(
    product.id,
    product.slug,
    brandID,
    categoryIDsCsv,
    getProductAttributeSignaturesCsv(product),
    getProductRelevancePrice(product),
    limit,
  )
}

async function loadCategoryRelatedProducts(
  product: Product,
  excludedProducts: Product[],
  relatedWithoutSameBrand: Product[],
  limit: number,
): Promise<Product[]> {
  const brandID = getRelationshipID(
    product.brand,
  )
  const categoryIDsCsv = getProductCategoryIDs(
    product,
  )
    .map(String)
    .sort((left, right) =>
      left.localeCompare(right),
    )
    .join(',')
  if (
    relatedWithoutSameBrand.length >= limit ||
    brandID === null
  ) {
    return relatedWithoutSameBrand
  }

  const fallbackProducts = await getCategoryRelatedProducts(
    product.id,
    product.slug,
    brandID,
    categoryIDsCsv,
    getProductAttributeSignaturesCsv(product),
    getProductRelevancePrice(product),
    [
      ...excludedProducts.map((excludedProduct) =>
        String(excludedProduct.id),
      ),
      ...relatedWithoutSameBrand.map((relatedProduct) =>
        String(relatedProduct.id),
      ),
    ]
      .sort((left, right) => left.localeCompare(right))
      .join(','),
    false,
    limit - relatedWithoutSameBrand.length,
  )

  return [
    ...relatedWithoutSameBrand,
    ...fallbackProducts,
  ]
}

async function loadProductRecommendationGroups(
  product: Product,
  limit: number,
  productTimer: ReturnType<typeof createProductRenderTimer>,
): Promise<{
  sameBrandProducts: Product[]
  relatedProducts: Product[]
  schemaProducts: Product[]
}> {
  const brandID = getRelationshipID(product.brand)
  const categoryIDsCsv = getProductCategoryIDs(product)
    .map(String)
    .sort((left, right) => left.localeCompare(right))
    .join(',')

  // The other-brand query excludes every same-brand candidate already, so it
  // can run alongside the same-brand query instead of waiting for its IDs.
  const [sameBrandProducts, relatedWithoutSameBrand] = await Promise.all([
    productTimer.measure('sameBrandRecommendations', () =>
      loadSameBrandRelatedProducts(product, limit),
    ),
    productTimer.measure('otherBrandRecommendations', () =>
      getCategoryRelatedProducts(
        product.id,
        product.slug,
        brandID,
        categoryIDsCsv,
        getProductAttributeSignaturesCsv(product),
        getProductRelevancePrice(product),
        '',
        true,
        limit,
      ),
    ),
  ])

  const relatedProducts = await productTimer.measure(
    'fallbackRecommendations',
    () => loadCategoryRelatedProducts(
      product,
      sameBrandProducts,
      relatedWithoutSameBrand,
      limit,
    ),
  )

  return {
    sameBrandProducts,
    relatedProducts,
    schemaProducts: [
      ...sameBrandProducts,
      ...relatedProducts,
    ].slice(0, limit),
  }
}

function normalizeAverageRating(
  value: unknown,
): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    return null
  }

  return Math.min(5, value)
}

function normalizeReviewCount(
  value: unknown,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value <= 0
  ) {
    return 0
  }

  return Math.floor(value)
}

function getOptionalString(
  value: unknown,
): string | null {
  if (typeof value !== 'string') {
    return null
  }

  const normalizedValue = value.trim()

  return normalizedValue || null
}

function normalizeReviewUser(
  value: unknown,
): ProductReviewItem['user'] {
  if (isRelationshipID(value)) {
    return value
  }

  if (!isRecord(value)) {
    return null
  }

  const id = getRelationshipID(value)

  if (id === null) {
    return null
  }

  return {
    id,
    name: getOptionalString(value.name),
    displayName: getOptionalString(
      value.displayName,
    ),
    firstName: getOptionalString(
      value.firstName,
    ),
    lastName: getOptionalString(
      value.lastName,
    ),
  }
}

function getReviewAuthorName(
  user: ProductReviewItem['user'],
): string {
  if (!user || typeof user !== 'object') {
    return 'Khách hàng ẩn danh'
  }

  const displayName =
    user.displayName?.trim()

  if (displayName) {
    return displayName
  }

  const name = user.name?.trim()

  if (name) {
    return name
  }

  const fullName = [
    user.firstName?.trim(),
    user.lastName?.trim(),
  ]
    .filter(
      (value): value is string =>
        typeof value === 'string' &&
        value.length > 0,
    )
    .join(' ')

  return fullName || 'Khách hàng ẩn danh'
}

function buildProductReviewJsonLd(
  review: ProductReviewItem,
  canonicalUrl: string,
) {
  const reviewBody =
    review.comment?.trim()
  const ratingValue = Number(review.rating)

  if (
    !reviewBody ||
    !Number.isFinite(ratingValue) ||
    ratingValue < 1 ||
    ratingValue > 5
  ) {
    return null
  }

  return {
    '@type': 'Review',
    '@id': `${canonicalUrl}#review-${review.id}`,
    author: {
      '@type': 'Person',
      name: getReviewAuthorName(review.user),
    },
    datePublished:
      review.createdAt || undefined,
    dateModified:
      review.updatedAt || undefined,
    reviewBody,
    reviewRating: {
      '@type': 'Rating',
      ratingValue,
      bestRating: 5,
      worstRating: 1,
    },
  }
}

function toProductReviewItem(
  value: unknown,
): ProductReviewItem | null {
  if (!isRecord(value)) {
    return null
  }

  const id = getRelationshipID(value.id)
  const rating = Number(value.rating)

  if (
    id === null ||
    !Number.isFinite(rating) ||
    rating < 1 ||
    rating > 5
  ) {
    return null
  }

  return {
    id,
    reviewerName: getOptionalString(value.reviewerName),
    rating,
    comment: getOptionalString(
      value.comment,
    ),
    createdAt: getOptionalString(
      value.createdAt,
    ),
    updatedAt: getOptionalString(
      value.updatedAt,
    ),
    user: normalizeReviewUser(
      value.user,
    ),
  }
}

const getApprovedReviews = cache(
  async (
    productID: Product['id'],
  ): Promise<ProductReviewItem[]> => {
    const cachedQuery = unstable_cache(
      async (): Promise<ProductReviewItem[]> => {
        const payload = await getPayload({
          config: configPromise,
        })

        const result = await payload.find({
          collection: 'reviews',
          where: {
            and: [
              {
                product: {
                  equals: productID,
                },
              },
              {
                status: {
                  equals: 'approved',
                },
              },
            ],
          },
          sort: '-createdAt',
          limit: APPROVED_REVIEWS_LIMIT,
          pagination: false,
          depth: 1,
          overrideAccess: false,
          select: {
            reviewerName: true,
            rating: true,
            comment: true,
            user: true,
            createdAt: true,
            updatedAt: true,
          },
        })

        return result.docs
          .map(toProductReviewItem)
          .filter(
            (
              review,
            ): review is ProductReviewItem =>
              review !== null,
          )
      },
      [
        'mfparis-approved-reviews-v3',
        String(productID),
      ],
      {
        revalidate:
          PRODUCT_REVALIDATE_SECONDS,
        tags: [
          REVIEWS_CACHE_TAG,
          `reviews:product:${productID}`,
        ],
      },
    )

    return cachedQuery()
  },
)

const getEffectivePrice = (
  basePrice: unknown,
  salePrice: unknown,
): number | null => {
  const normalizedBasePrice = Number(basePrice ?? 0)
  const normalizedSalePrice = Number(salePrice ?? 0)

  if (
    normalizedSalePrice > 0 &&
    normalizedBasePrice > 0 &&
    normalizedSalePrice < normalizedBasePrice
  ) {
    return normalizedSalePrice
  }

  return normalizedBasePrice > 0 ? normalizedBasePrice : null
}

const getOfferAvailability = (
  seoStatus: ProductSeoStatus,
  stock: unknown,
): string => {
  if (seoStatus === 'temporarily_out_of_stock') {
    return 'https://schema.org/OutOfStock'
  }

  if (
    seoStatus === 'discontinued_keep_page' ||
    seoStatus === 'discontinued_redirect'
  ) {
    return 'https://schema.org/Discontinued'
  }

  const normalizedStock = Number(stock ?? 0)

  return normalizedStock > 0
    ? 'https://schema.org/InStock'
    : 'https://schema.org/OutOfStock'
}

const DEFAULT_OFFER_RETURN_POLICY = {
  '@type': 'MerchantReturnPolicy',
  applicableCountry: 'VN',
  returnPolicyCategory:
    'https://schema.org/MerchantReturnFiniteReturnWindow',
  merchantReturnDays: 7,
}

const DEFAULT_OFFER_SHIPPING_DETAILS = {
  '@type': 'OfferShippingDetails',
  shippingDestination: {
    '@type': 'DefinedRegion',
    addressCountry: 'VN',
  },
  deliveryTime: {
    '@type': 'ShippingDeliveryTime',
    handlingTime: {
      '@type': 'QuantitativeValue',
      minValue: 0,
      maxValue: 1,
      unitCode: 'DAY',
    },
    transitTime: {
      '@type': 'QuantitativeValue',
      minValue: 1,
      maxValue: 5,
      unitCode: 'DAY',
    },
  },
}

const buildProductOffers = (
  currentProduct: Product,
) => {
  const canonicalUrl = getProductCanonicalUrl(
    currentProduct.slug,
  )
  const currentSeoStatus =
    getProductSeoStatus(currentProduct)

  if (
    currentProduct.productType === 'variable' &&
    Array.isArray(currentProduct.variants)
  ) {
    return currentProduct.variants
      .filter((variant) => variant?.isActive !== false)
      .map((variant) => {
        const price = getEffectivePrice(
          variant.basePrice,
          variant.salePrice,
        )

        if (!price) {
          return null
        }

        return {
          '@type': 'Offer',
          url: canonicalUrl,
          name: variant.name
            ? `${currentProduct.title} - ${variant.name}`
            : currentProduct.title,
          sku:
            variant.sku ||
            currentProduct.sku ||
            undefined,
          price,
          priceCurrency: 'VND',
          availability: getOfferAvailability(
            currentSeoStatus,
            variant.stock,
          ),
          itemCondition:
            'https://schema.org/NewCondition',
          seller: {
            '@id': `${SITE_ORIGIN}/#organization`,
          },
          hasMerchantReturnPolicy:
            DEFAULT_OFFER_RETURN_POLICY,
          shippingDetails:
            DEFAULT_OFFER_SHIPPING_DETAILS,
        }
      })
      .filter(Boolean)
  }

  const price = getEffectivePrice(
    currentProduct.price?.basePrice,
    currentProduct.price?.salePrice,
  )

  if (!price) {
    return undefined
  }

  return [
    {
      '@type': 'Offer',
      url: canonicalUrl,
      sku: currentProduct.sku || undefined,
      price,
      priceCurrency: 'VND',
      availability: getOfferAvailability(
        currentSeoStatus,
        currentProduct.price?.stock,
      ),
      itemCondition:
        'https://schema.org/NewCondition',
      seller: {
        '@id': `${SITE_ORIGIN}/#organization`,
      },
      hasMerchantReturnPolicy:
        DEFAULT_OFFER_RETURN_POLICY,
      shippingDetails:
        DEFAULT_OFFER_SHIPPING_DETAILS,
    },
  ]
}

function ProductRatingStars({
  rating,
}: Readonly<{
  rating: number
}>): JSX.Element {
  const normalizedRating = Math.min(
    5,
    Math.max(0, rating),
  )

  const filledStarCount = Math.round(
    normalizedRating,
  )

  return (
    <span
      role="img"
      aria-label={`${normalizedRating.toLocaleString(
        'vi-VN',
        {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        },
      )} trên 5 sao`}
      className="inline-flex shrink-0 items-center gap-1 leading-none"
    >
      {Array.from(
        { length: 5 },
        (_, index) => {
          const isFilled =
            index < filledStarCount

          return (
            <Star
              key={index}
              aria-hidden="true"
              size={18}
              strokeWidth={1.5}
              color={
                isFilled
                  ? '#F6A800'
                  : '#E5E7EB'
              }
              fill={
                isFilled
                  ? '#F6A800'
                  : '#E5E7EB'
              }
              style={{
                color: isFilled
                  ? '#F6A800'
                  : '#E5E7EB',
                fill: isFilled
                  ? '#F6A800'
                  : '#E5E7EB',
                flexShrink: 0,
              }}
            />
          )
        },
      )}
    </span>
  )
}

function StockAlertForm({
  product,
}: Readonly<{
  product: Product
}>): JSX.Element {
  return (
    <section
      aria-labelledby="stock-alert-heading"
      className="rounded-2xl border border-amber-200 bg-amber-50 p-5"
    >
      <p className="text-xs font-black uppercase tracking-widest text-amber-700">
        Hết hàng tạm thời
      </p>

      <h2
        id="stock-alert-heading"
        className="mt-2 text-lg font-black text-gray-950"
      >
        Nhận thông báo khi có hàng lại
      </h2>

      <p className="mt-2 text-sm leading-6 text-gray-600">
        Sản phẩm vẫn đang được MF PARIS phân phối.
        Hãy để lại email để nhận thông báo ngay khi
        hàng được bổ sung.
      </p>

      <form
        action="/api/stock-alerts"
        method="post"
        className="mt-5 space-y-3"
      >
        <input
          type="hidden"
          name="productId"
          value={String(product.id)}
        />

        <input
          type="hidden"
          name="productSlug"
          value={product.slug}
        />

        <input
          type="hidden"
          name="productTitle"
          value={product.title}
        />

        <input
          type="hidden"
          name="returnTo"
          value={getProductPath(product.slug)}
        />

        <label
          htmlFor="stock-alert-email"
          className="block text-xs font-bold uppercase tracking-wider text-gray-700"
        >
          Email của bạn
        </label>

        <input
          id="stock-alert-email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          maxLength={254}
          placeholder="email@example.com"
          className="min-h-12 w-full rounded-xl border border-amber-200 bg-white px-4 text-sm text-gray-950 outline-none transition placeholder:text-gray-400 focus:border-[#B72828] focus:ring-2 focus:ring-[#B72828]/15"
        />

        <button
          type="submit"
          className="flex min-h-12 w-full items-center justify-center rounded-xl bg-[#B72828] px-5 text-sm font-black text-white transition hover:bg-[#951F1F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B72828] focus-visible:ring-offset-2"
        >
          Nhận thông báo khi có hàng lại
        </button>
      </form>

      <p className="mt-3 text-[11px] leading-5 text-gray-500">
        Email chỉ được sử dụng để thông báo tình trạng
        hàng của sản phẩm này.
      </p>
    </section>
  )
}

function DiscontinuedBanner(): JSX.Element {
  return (
    <section
      role="status"
      className="rounded-3xl border border-red-200 bg-red-50 px-6 py-5 shadow-sm md:px-8"
    >
      <p className="text-xs font-black uppercase tracking-[0.18em] text-[#B72828]">
        Thông báo sản phẩm
      </p>

      <h2 className="mt-2 text-xl font-black text-gray-950 md:text-2xl">
        Sản phẩm này đã ngừng kinh doanh
      </h2>

      <p className="mt-2 max-w-3xl text-sm leading-6 text-gray-600">
        MF PARIS không còn nhận đơn cho sản phẩm này.
        Bạn có thể xem các sản phẩm cùng thương hiệu
        hoặc cùng danh mục được gợi ý bên dưới.
      </p>
    </section>
  )
}

function DiscontinuedPurchasePanel(): JSX.Element {
  return (
    <section className="rounded-2xl border border-gray-200 bg-gray-100 p-5">
      <p className="text-xs font-black uppercase tracking-widest text-gray-500">
        Đã ngừng kinh doanh
      </p>

      <h2 className="mt-2 text-lg font-black text-gray-950">
        Sản phẩm không còn khả dụng
      </h2>

      <p className="mt-2 text-sm leading-6 text-gray-600">
        Chức năng mua hàng đã được vô hiệu hóa để
        tránh phát sinh đơn cho sản phẩm không còn
        phân phối.
      </p>

      <Link
        href="/products"
        className="mt-5 flex min-h-12 items-center justify-center rounded-xl bg-[#B72828] px-5 text-sm font-black text-white transition hover:bg-[#951F1F]"
      >
        Khám phá sản phẩm khác
      </Link>
    </section>
  )
}

export async function generateMetadata({
  params,
}: ProductPageProps): Promise<Metadata> {
  const { slug: rawSlug } = await params
  const slug = normalizeSlug(rawSlug)

  if (!slug) {
    notFound()
  }

  const product = await getProductBySlug(slug)

  if (!product) {
    notFound()
  }

  const seoStatus =
    getProductSeoStatus(product)

  const metadataContent =
    getProductMetadataContent(product)

  const canonicalUrl = getSeoCanonical(
    product,
    getProductCanonicalUrl(product.slug),
  )

  const openGraphImage =
    getProductOpenGraphImageData(product)
  const seoOpenGraphImageUrl =
    getMediaUrl(getSeoMedia(product, 'ogImage'))
  const twitterImageUrl =
    getMediaUrl(getSeoMedia(product, 'twitterImage')) ||
    seoOpenGraphImageUrl ||
    openGraphImage?.url

  const shouldNoindex =
    seoStatus === 'discontinued_keep_page'
  const index = getSeoIndexValue(
    product,
    !shouldNoindex,
  )
  const follow = getSeoFollowValue(product)

  return {
    title: getMetadataTitle(metadataContent.title),
    description: metadataContent.description,

    alternates: {
      canonical: canonicalUrl,
    },

    robots: {
      index,
      follow,
      googleBot: {
        index,
        follow,
        'max-image-preview': 'large',
        'max-snippet': -1,
        'max-video-preview': -1,
      },
    },

    openGraph: {
      type: 'website',
      locale: 'vi_VN',
      siteName: 'MF PARIS',
      title: getSeoText(product, 'ogTitle') || metadataContent.title,
      description:
        getSeoText(product, 'ogDescription') ||
        metadataContent.description,
      url: canonicalUrl,
      images: seoOpenGraphImageUrl || openGraphImage
        ? [
          {
            url: seoOpenGraphImageUrl || openGraphImage?.url || '',
            alt: product.title,
            width: openGraphImage?.width,
            height: openGraphImage?.height,
          },
        ]
        : undefined,
    },

    twitter: {
      card: 'summary_large_image',
      title: metadataContent.title,
      description: metadataContent.description,
      images: twitterImageUrl
        ? [twitterImageUrl]
        : undefined,
    },
  }
}

export default async function ProductPage({
  params,
}: ProductPageProps): Promise<JSX.Element> {
  const { slug: rawSlug } = await params
  const slug = normalizeSlug(rawSlug)

  if (!slug) {
    notFound()
  }

  const productTimer = createProductRenderTimer(slug)
  const product = await getProductBySlug(slug)
  const productQueryMs = productTimer.elapsedMs()

  if (!product) {
    notFound()
  }

  await enforceProductLifecycleRedirect(product)

  const seoStatus =
    getProductSeoStatus(product)

  const metadataContent =
    getProductMetadataContent(product)

  const schemaAvailability =
    getSchemaAvailability(seoStatus)

  const brand = getProductBrand(product)
  const categories =
    getProductCategories(product)
  const productBreadcrumbItems =
    getProductCategoryBreadcrumbItems(product)

  const relatedProductsLimit =
    seoStatus === 'discontinued_keep_page'
      ? DISCONTINUED_RELATED_PRODUCTS_LIMIT
      : DEFAULT_RELATED_PRODUCTS_LIMIT


  const internalLinkingConfig = getInternalLinkingConfig(product)

  const canonicalUrl = getProductCanonicalUrl(product.slug)
  const [
    linkedProductDescription,
    recommendationGroups,
    approvedReviews,
  ] = await Promise.all([
    productTimer.measure('internalLinks', async () => {
      const payload = await getPayload({ config: configPromise })
      return applyInternalLinksForRender({
        html: product.description,
        currentUrl: canonicalUrl,
        scope: 'products',
        payload,
        ...internalLinkingConfig,
      })
    }),
    productTimer.measure(
      'recommendations',
      () => loadProductRecommendationGroups(
        product,
        relatedProductsLimit,
        productTimer,
      ),
    ),
    productTimer.measure('reviews', () => getApprovedReviews(product.id)),
  ])

  productTimer.log(productQueryMs)

  const sameBrandRelatedProducts =
    recommendationGroups.sameBrandProducts
  const otherRelatedProducts =
    recommendationGroups.relatedProducts
  const relatedProducts =
    recommendationGroups.schemaProducts

  const averageRating =
    typeof product.averageRating ===
      'number' &&
      Number.isFinite(
        product.averageRating,
      ) &&
      product.averageRating > 0
      ? Math.min(5, product.averageRating)
      : null

  const reviewCount =
    typeof product.reviewCount ===
      'number' &&
      Number.isFinite(
        product.reviewCount,
      ) &&
      product.reviewCount > 0
      ? Math.floor(product.reviewCount)
      : 0

  const displayRating =
    averageRating !== null &&
      reviewCount > 0
      ? averageRating
      : null

  const getProductImageUrls = (
    currentProduct: Product,
  ): string[] => {
    if (!Array.isArray(currentProduct.images)) {
      return []
    }

    return currentProduct.images
      .map((item) => getMediaUrl(item.image))
      .filter(
        (url): url is string =>
          Boolean(url),
      )
  }

  const buildProductJsonLd = (
    currentProduct: Product,
    reviews: ProductReviewItem[],
  ) => {
    const currentBrand =
      getProductBrand(currentProduct)
    const normalizedReviewCount =
      normalizeReviewCount(
        currentProduct.reviewCount,
      )
    const normalizedAverageRating =
      normalizeAverageRating(
        currentProduct.averageRating,
      )
    const canonicalUrl =
      getProductCanonicalUrl(
        currentProduct.slug,
      )
    const imageUrls =
      getProductImageUrls(currentProduct)
    const reviewJsonLd = reviews
      .map((review) =>
        buildProductReviewJsonLd(
          review,
          canonicalUrl,
        ),
      )
      .filter(
        (
          review,
        ): review is NonNullable<
          ReturnType<
            typeof buildProductReviewJsonLd
          >
        > => review !== null,
      )


    const jsonLd: Record<
      string,
      unknown
    > = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      '@id': `${canonicalUrl}#product`,
      name: currentProduct.title,
      url: canonicalUrl,
      description:
        getProductDescription(
          currentProduct,
        ),
      image: imageUrls,
      sku:
        currentProduct.sku || undefined,
      gtin:
        currentProduct.gtin || undefined,
      mpn:
        currentProduct.mpn || undefined,
      brand: currentBrand
        ? {
          '@type': 'Brand',
          name: currentBrand.name,
        }
        : undefined,
      offers: buildProductOffers(currentProduct),
    }

    if (reviewJsonLd.length > 0) {
      jsonLd.review = reviewJsonLd
    }

    if (
      normalizedAverageRating &&
      normalizedReviewCount > 0
    ) {
      jsonLd.aggregateRating = {
        '@type': 'AggregateRating',
        ratingValue:
          normalizedAverageRating,
        reviewCount:
          normalizedReviewCount,
        bestRating: 5,
        worstRating: 1,
      }
    }

    return jsonLd
  }

  const getProductFaqItems = (
    currentProduct: Product,
  ): ProductFaqItem[] => {
    const rawFaq =
      (currentProduct as any)?.seo?.faq ||
      (currentProduct as any)?.faq ||
      []

    if (!Array.isArray(rawFaq)) {
      return []
    }

    return rawFaq
      .map((item: any) => {
        const question =
          typeof item?.question === 'string'
            ? item.question.trim()
            : ''
        const answer =
          typeof item?.answer === 'string'
            ? item.answer.trim()
            : ''

        if (!question || !answer) {
          return null
        }

        return {
          question,
          answer,
        }
      })
      .filter(
        (item): item is ProductFaqItem =>
          item !== null,
      )
  }

  const buildProductFaqJsonLd = (
    currentProduct: Product,
  ) => {
    const faqItems =
      getProductFaqItems(currentProduct)

    const mainEntity = faqItems.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: item.answer,
      },
    }))

    if (mainEntity.length === 0) {
      return null
    }

    return {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      '@id': `${getProductCanonicalUrl(currentProduct.slug)}#faq`,
      mainEntity,
    }
  }

  const buildProductBreadcrumbJsonLd = (
    currentProduct: Product,
  ) => {
    const canonicalUrl =
      getProductCanonicalUrl(currentProduct.slug)
    const items = [
      {
        name: 'Trang chủ',
        url: SITE_ORIGIN,
      },
      ...getProductCategoryBreadcrumbItems(
        currentProduct,
      ).map((item) => ({
        name: item.name,
        url: SITE_ORIGIN + item.url,
      })),
      {
        name: currentProduct.title,
        url: canonicalUrl,
      },
    ]

    return {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      '@id': `${canonicalUrl}#breadcrumb`,
      itemListElement: items.map((item, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: item.name,
        item: item.url,
      })),
    }
  }

  const cleanJsonLdObject = (
    value: Record<string, unknown>,
  ): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(value).filter(([, item]) => {
        if (
          item === undefined ||
          item === null ||
          item === ''
        ) {
          return false
        }

        return !Array.isArray(item) || item.length > 0
      }),
    )

  const getMediaImageObject = (
    media: Media,
    fallbackCaption: string,
  ): Record<string, unknown> | null => {
    const url = getMediaUrl(media)

    if (!url) {
      return null
    }

    return cleanJsonLdObject({
      '@type': 'ImageObject',
      '@id': url,
      url,
      width:
        media.width !== undefined && media.width !== null
          ? String(media.width)
          : undefined,
      height:
        media.height !== undefined && media.height !== null
          ? String(media.height)
          : undefined,
      caption:
        media.alt ||
        media.title ||
        fallbackCaption,
      inLanguage: 'vi',
    })
  }

  const getRankMathProductImageObject = (
    media: Media,
  ): Record<string, unknown> | null => {
    const url = getMediaUrl(media)

    if (!url) {
      return null
    }

    return cleanJsonLdObject({
      '@type': 'ImageObject',
      url,
      height:
        media.height !== undefined && media.height !== null
          ? String(media.height)
          : undefined,
      width:
        media.width !== undefined && media.width !== null
          ? String(media.width)
          : undefined,
    })
  }

  const getProductImageMedia = (
    currentProduct: Product,
  ): Media[] => {
    if (!Array.isArray(currentProduct.images)) {
      return []
    }

    return currentProduct.images
      .map((item) => item.image)
      .filter(isPopulatedMedia)
  }

  const getProductImageObjects = (
    currentProduct: Product,
  ): Record<string, unknown>[] =>
    getProductImageMedia(currentProduct)
      .map((media) => getRankMathProductImageObject(media))
      .filter(
        (
          item,
        ): item is Record<string, unknown> =>
          item !== null,
      )

  const getPrimaryProductImageObject = (
    currentProduct: Product,
  ): Record<string, unknown> | null => {
    const primaryMedia =
      getProductImageMedia(currentProduct)[0]

    return primaryMedia
      ? getMediaImageObject(
        primaryMedia,
        currentProduct.title,
      )
      : null
  }

  const getPrimaryProductImageUrl = (
    currentProduct: Product,
  ): string | undefined => {
    const primaryMedia =
      getProductImageMedia(currentProduct)[0]

    return primaryMedia
      ? getMediaUrl(primaryMedia) || undefined
      : undefined
  }

  const getProductCategoryTrail = (
    currentProduct: Product,
  ): string | undefined => {
    const breadcrumbItems =
      getProductCategoryBreadcrumbItems(
        currentProduct,
      )

    if (!breadcrumbItems.length) {
      return undefined
    }

    return breadcrumbItems
      .map((item) => item.name)
      .join(' > ')
  }

  const getProductAdditionalProperties = (
    currentProduct: Product,
  ): Record<string, unknown>[] | undefined => {
    const specifications =
      currentProduct.specifications || []

    const properties = specifications
      .map((item) =>
        item.label && item.value
          ? cleanJsonLdObject({
            '@type': 'PropertyValue',
            name: item.label,
            value: item.value,
          })
          : null,
      )
      .filter(
        (
          item,
        ): item is Record<string, unknown> =>
          item !== null,
      )

    return properties.length ? properties : undefined
  }

  const buildRankMathBreadcrumbJsonLd = (
    currentProduct: Product,
  ) => {
    const canonicalUrl =
      getProductCanonicalUrl(currentProduct.slug)
    const items = [
      {
        name: 'Trang chủ',
        url: SITE_ORIGIN,
      },
      ...getProductCategoryBreadcrumbItems(
        currentProduct,
      ).map((item) => ({
        name: item.name,
        url: SITE_ORIGIN + item.url,
      })),
      {
        name: currentProduct.title,
        url: canonicalUrl,
      },
    ]

    return {
      '@type': 'BreadcrumbList',
      '@id': canonicalUrl + '#breadcrumb',
      itemListElement: items.map((item, index) => ({
        '@type': 'ListItem',
        position: String(index + 1),
        item: {
          '@id': item.url,
          name: item.name,
        },
      })),
    }
  }

  const getRankMathVariantUrl = (
    currentProduct: Product,
    variant: NonNullable<Product['variants']>[number],
  ): string => {
    const canonicalUrl =
      getProductCanonicalUrl(currentProduct.slug)

    if (!Array.isArray(variant.optionValues)) {
      return canonicalUrl
    }

    const params = new URLSearchParams()

    variant.optionValues.forEach((optionValue) => {
      if (!isRecord(optionValue)) {
        return
      }

      const attribute = optionValue.attribute
      const attributeSlug = isRecord(attribute)
        ? typeof attribute.wooTaxonomySlug === 'string' && attribute.wooTaxonomySlug.trim()
          ? attribute.wooTaxonomySlug.trim()
          : typeof attribute.slug === 'string' && attribute.slug.trim()
            ? attribute.slug.trim()
            : ''
        : ''
      const valueSlug =
        typeof optionValue.slug === 'string'
          ? optionValue.slug.trim()
          : ''

      if (!attributeSlug || !valueSlug) {
        return
      }

      const queryKey = attributeSlug.startsWith('attribute_')
        ? attributeSlug
        : 'attribute_' + attributeSlug

      params.set(queryKey, valueSlug)
    })

    const query = params.toString()

    return query ? canonicalUrl + '?' + query : canonicalUrl
  }

  const getRankMathPriceValidUntil = (): string => {
    const currentYear = new Date().getFullYear()

    return String(currentYear + 1) + '-12-31'
  }

  const buildRankMathOfferJsonLd = (
    url: string,
    price: number,
    availability: string,
    description?: string,
  ): Record<string, unknown> =>
    cleanJsonLdObject({
      '@type': 'Offer',
      description,
      price: String(price),
      priceCurrency: 'VND',
      availability,
      itemCondition: 'NewCondition',
      priceValidUntil: getRankMathPriceValidUntil(),
      url,
    })

  const buildRankMathVariantJsonLd = (
    currentProduct: Product,
    variant: NonNullable<Product['variants']>[number],
  ): Record<string, unknown> | null => {
    const productDescription =
      getProductDescription(currentProduct)
    const price = getEffectivePrice(
      variant.basePrice,
      variant.salePrice,
    )

    if (!price) {
      return null
    }

    const variantImageUrl =
      isPopulatedMedia(variant.image)
        ? getMediaUrl(variant.image)
        : getPrimaryProductImageUrl(currentProduct)
    const variantUrl = getRankMathVariantUrl(
      currentProduct,
      variant,
    )

    return cleanJsonLdObject({
      '@type': 'Product',
      sku:
        variant.sku ||
        currentProduct.sku ||
        undefined,
      name: variant.name
        ? currentProduct.title + ' - ' + variant.name
        : currentProduct.title,
      description: productDescription,
      image: variantImageUrl,
      offers: buildRankMathOfferJsonLd(
        variantUrl,
        price,
        getOfferAvailability(
          getProductSeoStatus(currentProduct),
          variant.stock,
        ),
        productDescription,
      ),
    })
  }

  const buildRankMathProductSchemaGraph = (
    currentProduct: Product,
    reviews: ProductReviewItem[],
    faqItems: ProductFaqItem[],
    currentMetadataContent: ProductMetadataContent,
    relatedProductsForSchema: Product[],
  ) => {
    const canonicalUrl =
      getProductCanonicalUrl(currentProduct.slug)
    const currentBrand =
      getProductBrand(currentProduct)
    const imageObjects =
      getProductImageObjects(currentProduct)
    const primaryImage =
      getPrimaryProductImageObject(currentProduct)
    const breadcrumb =
      buildRankMathBreadcrumbJsonLd(currentProduct)
    const productJsonLd =
      buildProductJsonLd(currentProduct, reviews)
    const productDescription =
      getProductDescription(currentProduct)
    const currentSeoStatus =
      getProductSeoStatus(currentProduct)
    const isVariableProduct =
      currentProduct.productType === 'variable' &&
      Array.isArray(currentProduct.variants) &&
      currentProduct.variants.some(
        (variant) => variant?.isActive !== false,
      )

    const reviewJsonLd = Array.isArray(
      productJsonLd.review,
    )
      ? productJsonLd.review.map((review) => {
        const {
          reviewBody,
          dateModified,
          ...rest
        } = review as Record<string, unknown>

        return cleanJsonLdObject({
          ...rest,
          description: reviewBody,
        })
      })
      : undefined

    const aggregateRating = isRecord(
      productJsonLd.aggregateRating,
    )
      ? cleanJsonLdObject({
        '@type': 'AggregateRating',
        ratingValue:
          productJsonLd.aggregateRating.ratingValue !== undefined
            ? String(productJsonLd.aggregateRating.ratingValue)
            : undefined,
        bestRating:
          productJsonLd.aggregateRating.bestRating !== undefined
            ? String(productJsonLd.aggregateRating.bestRating)
            : '5',
        ratingCount:
          productJsonLd.aggregateRating.ratingCount !== undefined
            ? String(productJsonLd.aggregateRating.ratingCount)
            : productJsonLd.aggregateRating.reviewCount !== undefined
              ? String(productJsonLd.aggregateRating.reviewCount)
              : undefined,
        reviewCount:
          productJsonLd.aggregateRating.reviewCount !== undefined
            ? String(productJsonLd.aggregateRating.reviewCount)
            : productJsonLd.aggregateRating.ratingCount !== undefined
              ? String(productJsonLd.aggregateRating.ratingCount)
              : undefined,
      })
      : undefined

    const simplePrice = getEffectivePrice(
      currentProduct.price?.basePrice,
      currentProduct.price?.salePrice,
    )
    const relatedProductsItemList =
      buildRelatedItemListSchema({
        url: canonicalUrl,
        id: 'related-products',
        name: 'Sản phẩm liên quan',
        itemType: 'Product',
        items: relatedProductsForSchema.map(
          (relatedProduct) => ({
            url: getProductPath(relatedProduct.slug),
            name: relatedProduct.title,
            description:
              getProductDescription(relatedProduct),
            image:
              getPrimaryProductImageUrl(relatedProduct),
            type: 'Product',
            datePublished: relatedProduct.createdAt,
            dateModified: relatedProduct.updatedAt,
          }),
        ),
      })

    const productNode = cleanJsonLdObject({
      '@type': isVariableProduct
        ? 'ProductGroup'
        : 'Product',
      brand: currentBrand
        ? {
          '@type': 'Brand',
          name: currentBrand.name,
        }
        : undefined,
      name: currentProduct.title,
      description: productDescription,
      sku: currentProduct.sku || undefined,
      category:
        getProductCategoryTrail(currentProduct),
      mainEntityOfPage: {
        '@id': canonicalUrl + '#webpage',
      },
      image: imageObjects.length
        ? imageObjects
        : productJsonLd.image,
      aggregateRating,
      review: reviewJsonLd,
      additionalProperty:
        getProductAdditionalProperties(
          currentProduct,
        ),
      url: canonicalUrl,
      productGroupID: isVariableProduct
        ? String(
          currentProduct.sku ||
          currentProduct.id,
        )
        : undefined,
      hasVariant: isVariableProduct
        ? currentProduct.variants
          ?.filter(
            (variant) =>
              variant?.isActive !== false,
          )
          .map((variant) =>
            buildRankMathVariantJsonLd(
              currentProduct,
              variant,
            ),
          )
          .filter(
            (
              item,
            ): item is Record<string, unknown> =>
              item !== null,
          )
        : undefined,
      offers:
        !isVariableProduct && simplePrice
          ? buildRankMathOfferJsonLd(
            canonicalUrl,
            simplePrice,
            getOfferAvailability(
              currentSeoStatus,
              currentProduct.price?.stock,
            ),
            productDescription,
          )
          : undefined,
      '@id': canonicalUrl + '#richSnippet',
    })

    const faqNode = faqItems.length
      ? {
        '@type': 'FAQPage',
        '@id': canonicalUrl + '#faq',
        mainEntity: faqItems.map((item) => ({
          '@type': 'Question',
          name: item.question,
          acceptedAnswer: {
            '@type': 'Answer',
            text: item.answer,
          },
        })),
      }
      : null

    return {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': [
            'Organization',
            'Person',
          ],
          '@id': SITE_ORIGIN + '/#person',
          name: 'MF Paris',
          url: SITE_ORIGIN,
          email: 'mfparisvn@gmail.com',
          address: {
            '@type': 'PostalAddress',
            streetAddress: '220/24 Nguyễn Oanh, Phường Gò Vấp',
            addressLocality: 'Gò Vấp',
            addressRegion: 'Hồ Chí Minh',
            postalCode: '700000',
          },
          logo: {
            '@type': 'ImageObject',
            '@id': SITE_ORIGIN + '/#logo',
            url: 'https://mfparis.vn/api/media/file/logo-thuong-hieu-marais-de-france-1200x1200-1-edited-e1768551529162.webp',
            contentUrl:
              'https://mfparis.vn/api/media/file/logo-thuong-hieu-marais-de-france-1200x1200-1-edited-e1768551529162.webp',
            caption: 'MF Paris',
            inLanguage: 'vi',
            width: '512',
            height: '512',
          },
          telephone: '0792979299',
          image: {
            '@id': SITE_ORIGIN + '/#logo',
          },
        },
        {
          '@type': 'WebSite',
          '@id': SITE_ORIGIN + '/#website',
          url: SITE_ORIGIN,
          name: 'MF Paris',
          publisher: {
            '@id': SITE_ORIGIN + '/#person',
          },
          inLanguage: 'vi',
        },
        primaryImage,
        breadcrumb,
        cleanJsonLdObject({
          '@type': 'WebPage',
          '@id': canonicalUrl + '#webpage',
          url: canonicalUrl,
          name: currentMetadataContent.title,
          datePublished:
            currentProduct.createdAt,
          dateModified:
            currentProduct.updatedAt,
          isPartOf: {
            '@id': SITE_ORIGIN + '/#website',
          },
          primaryImageOfPage: primaryImage
            ? {
              '@id': primaryImage['@id'],
            }
            : undefined,
          inLanguage: 'vi',
          breadcrumb: {
            '@id': canonicalUrl + '#breadcrumb',
          },
        }),
        productNode,
        faqNode,
        relatedProductsItemList,
      ].filter(Boolean),
    }
  }


  const productFaqItems =
    getProductFaqItems(product)
  const productSchemaGraph =
    buildRankMathProductSchemaGraph(
      product,
      approvedReviews,
      productFaqItems,
      metadataContent,
      relatedProducts,
    )
  return (
    <div
      className="min-h-screen bg-[#F0F2F5] pb-20 lg:pb-12"
      data-product-seo-status={seoStatus}
      data-schema-availability={
        schemaAvailability
      }
    >
      <script
        type="application/ld+json"
        className="rank-math-schema-pro"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(
            productSchemaGraph,
          ).replace(/</gu, '\\u003c'),
        }}
      />

      <ProductQuickNav description={linkedProductDescription.html} />

      <div className="border-b border-gray-100 bg-white">
        <nav
          aria-label="Breadcrumb"
          className="container-ux flex h-11 items-center gap-1.5 text-xs font-medium text-gray-500 md:h-12"
        >
          <Link
            href="/"
            className="line-clamp-1 hover:text-black"
          >
            Trang chủ
          </Link>

          {productBreadcrumbItems.map((item) => (
            <span
              key={item.url}
              className="contents"
            >
              <ChevronRight
                aria-hidden="true"
                size={14}
              />

              <Link
                href={item.url}
                className="line-clamp-1 hover:text-black"
              >
                {item.name}
              </Link>
            </span>
          ))}

          <ChevronRight
            aria-hidden="true"
            size={14}
          />

          <span
            aria-current="page"
            className="line-clamp-1 text-gray-900"
          >
            {product.title}
          </span>
        </nav>
      </div>

      <div className="container-ux mt-4 md:mt-6 lg:mt-8">
        <div className="flex flex-col gap-6 lg:gap-8">
          {seoStatus ===
            'discontinued_keep_page' ? (
            <DiscontinuedBanner />
          ) : null}

          <div className="grid grid-cols-1 overflow-visible rounded-3xl bg-white shadow-sm lg:grid-cols-12">
            <div className="bg-white p-3 sm:p-4 md:p-6 lg:col-span-7 lg:border-r lg:border-gray-100 lg:p-8">
              <div className="lg:sticky lg:top-44">
                <div className="overflow-hidden rounded-2xl">
                  <ProductGallery
                    images={product.images ?? []}
                    variants={product.variants ?? []}
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col p-5 md:p-8 lg:col-span-5 lg:p-10">
              <div className="mb-6">
                {brand ? (
                  <Link
                    href={`/brands/${brand.slug}`}
                    className="text-xs font-black uppercase tracking-widest text-[#B72828]"
                  >
                    {brand.name}
                  </Link>
                ) : null}

                <h1 className="mt-3 font-sans text-xl font-bold leading-tight md:text-3xl lg:text-[2.1rem]">
                  {product.title}
                </h1>

                <div className="mt-4 min-h-6">
                  {displayRating !== null ? (
                    <Link
                      href="#product-reviews-heading"
                      aria-label={`${displayRating.toLocaleString(
                        'vi-VN',
                        {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        },
                      )} trên 5 sao từ ${reviewCount.toLocaleString(
                        'vi-VN',
                      )} đánh giá`}
                      className="inline-flex w-fit flex-nowrap items-center gap-2 whitespace-nowrap rounded-md leading-none outline-none transition-opacity hover:opacity-75 focus-visible:ring-2 focus-visible:ring-[#B72828] focus-visible:ring-offset-2"
                    >
                      <ProductRatingStars
                        rating={displayRating}
                      />

                      <span className="shrink-0 text-sm font-black tabular-nums text-gray-900">
                        {displayRating.toLocaleString(
                          'vi-VN',
                          {
                            minimumFractionDigits: 1,
                            maximumFractionDigits: 1,
                          },
                        )}
                      </span>

                      <span
                        aria-hidden="true"
                        className="h-4 w-px shrink-0 bg-gray-200"
                      />

                      <span className="shrink-0 text-sm font-medium text-gray-500">
                        {reviewCount.toLocaleString(
                          'vi-VN',
                        )}{' '}
                        đánh giá
                      </span>
                    </Link>
                  ) : (
                    <Link
                      href="#product-reviews-heading"
                      className="inline-flex items-center text-sm font-medium text-gray-500 transition-colors hover:text-[#B72828]"
                    >
                      Chưa có đánh giá · Viết đánh giá đầu tiên
                    </Link>
                  )}
                </div>
              </div>

              {seoStatus === 'active' ? (
                <ProductPurchase product={product} />
              ) : null}

              {seoStatus ===
                'temporarily_out_of_stock' ? (
                <StockAlertForm product={product} />
              ) : null}

              {seoStatus ===
                'discontinued_keep_page' ? (
                <DiscontinuedPurchasePanel />
              ) : null}

              {categories.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-gray-400">
                    Danh mục:
                  </span>

                  {categories.map((category) => (
                    <Link
                      key={category.id}
                      href={`/categories/${category.slug}`}
                      className="rounded-full border border-gray-200 bg-white px-3 py-1 text-[11px] font-semibold text-gray-700 transition-colors hover:border-black hover:text-black"
                    >
                      {category.name}
                    </Link>
                  ))}
                </div>
              ) : null}

              {Array.isArray(
                product.specifications,
              ) &&
                product.specifications.length > 0 ? (
                <div className="mt-5 rounded-2xl border border-gray-100 bg-[#F8F9FB] p-5">
                  <div className="mb-4 flex items-center gap-2">
                    <div className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-[#B72828]">
                      <Info
                        aria-hidden="true"
                        size={16}
                      />
                    </div>

                    <h2 className="text-sm font-black uppercase tracking-wider text-gray-900">
                      Thông số kỹ thuật
                    </h2>
                  </div>

                  <dl className="divide-y divide-gray-200">
                    {product.specifications.map(
                      (
                        specification,
                        index,
                      ) => (
                        <div
                          key={
                            specification.id ??
                            `${specification.label}-${index}`
                          }
                          className="grid grid-cols-12 gap-3 py-3 text-sm"
                        >
                          <dt className="col-span-5 font-semibold text-gray-500">
                            {specification.label}
                          </dt>

                          <dd className="col-span-7 font-bold text-gray-900">
                            {specification.value}
                          </dd>
                        </div>
                      ),
                    )}
                  </dl>
                </div>
              ) : null}

              <div className="mt-8 grid grid-cols-2 gap-4 border-t border-gray-100 pt-8">
                <div className="flex items-center gap-3">
                  <div className="rounded-full bg-blue-50 p-2.5 text-blue-600">
                    <Truck
                      aria-hidden="true"
                      size={20}
                    />
                  </div>

                  <div>
                    <p className="text-xs font-bold uppercase">
                      Giao nhanh 2h
                    </p>

                    <p className="text-[10px] text-gray-500">
                      Hà Nội &amp; TP.HCM
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="rounded-full bg-green-50 p-2.5 text-green-600">
                    <ShieldCheck
                      aria-hidden="true"
                      size={20}
                    />
                  </div>

                  <div>
                    <p className="text-xs font-bold uppercase">
                      100% Chính hãng
                    </p>

                    <p className="text-[10px] text-gray-500">
                      Bảo hành đầy đủ
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-10">
            <FragranceProfile
              data={product.fragranceProfile}
              scoreMax={10}
              title="Kiến trúc mùi hương"
              eyebrow="Fragrance profile"
            />
            <ProductRichTextContent description={linkedProductDescription.html} />


            {productFaqItems.length > 0 ? (
              <section
                aria-labelledby="product-faq-heading"
                className="rounded-[2rem] bg-white p-6 shadow-sm md:p-8"
              >
                <div className="mb-5">
                  <p className="text-xs font-black uppercase tracking-[0.18em] text-[#B72828]">
                    FAQ
                  </p>

                  <h2
                    id="product-faq-heading"
                    className="mt-2 text-2xl font-black text-gray-950"
                  >
                    Câu hỏi thường gặp
                  </h2>
                </div>

                <div className="divide-y divide-gray-100">
                  {productFaqItems.map((item, index) => (
                    <details
                      key={`${item.question}-${index}`}
                      className="group py-4"
                    >
                      <summary className="cursor-pointer list-none text-base font-bold text-gray-950 marker:hidden">
                        {item.question}
                      </summary>

                      <p className="mt-3 whitespace-pre-line text-sm leading-7 text-gray-600">
                        {item.answer}
                      </p>
                    </details>
                  ))}
                </div>
              </section>
            ) : null}

            <ProductReviews
              productId={product.id}
              reviews={approvedReviews}
            />

            <div className="rounded-[2.5rem] bg-[#16423C] p-8 text-white md:p-10">
              <div className="flex flex-col items-center gap-6 md:flex-row md:items-start">
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border border-white/20 bg-white/10 text-amber-400">
                  <UserCheck
                    aria-hidden="true"
                    size={32}
                  />
                </div>

                <div className="text-center md:text-left">
                  <h2 className="text-lg font-bold uppercase italic">
                    Chuyên gia MF PARIS tư vấn
                  </h2>

                  <p className="mt-3 text-[15px] leading-relaxed text-emerald-100/80">
                    Nếu bạn có thắc mắc về cách sử
                    dụng hoặc thành phần, hãy nhấn
                    Chat ngay để được hỗ trợ 24/7.
                  </p>
                </div>
              </div>
            </div>
          </div>

          <RelatedProducts
            products={sameBrandRelatedProducts}
            headingId="same-brand-products-heading"
            eyebrow="Cùng thương hiệu"
            title="Sản phẩm cùng thương hiệu"
            description="Các sản phẩm cùng thương hiệu đang được MF PARIS phân phối."
            emptyMessage="Chưa có sản phẩm cùng thương hiệu khác để hiển thị."
          />

          <RelatedProducts
            products={otherRelatedProducts}
            headingId="related-products-heading"
            eyebrow={
              seoStatus === 'discontinued_keep_page'
                ? 'Gợi ý thay thế'
                : 'Gợi ý thêm'
            }
            title={
              seoStatus === 'discontinued_keep_page'
                ? 'Sản phẩm bạn có thể quan tâm'
                : 'Sản phẩm liên quan'
            }
            description={
              seoStatus === 'discontinued_keep_page'
                ? 'Các sản phẩm cùng danh mục hoặc có nhu cầu sử dụng tương tự.'
                : 'Các sản phẩm liên quan theo danh mục, thuộc tính, mức giá và nhu cầu sử dụng.'
            }
            emptyMessage="Chưa có sản phẩm liên quan phù hợp để hiển thị."
            className={
              seoStatus === 'discontinued_keep_page'
                ? 'rounded-3xl border border-red-100 bg-white p-5 shadow-sm md:p-8'
                : undefined
            }
          />
        </div>
      </div>
    </div>
  )
}
