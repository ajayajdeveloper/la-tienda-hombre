import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react'

// Empty in dev and in the single-origin production setup (requests go to
// /api on the same host). Set VITE_API_URL only when the API lives on another
// domain, e.g. https://api.example.com.
export const API_BASE = `${import.meta.env.VITE_API_URL ?? ''}/api`

/**
 * RTK Query owns all SERVER state: data that lives in Postgres and that the
 * browser only borrows. It caches each response by its arguments, shares one
 * request between every component that asks for the same data, tracks
 * loading/error states, and refetches when a mutation invalidates a tag.
 * The hand-written useEffect + useState + cancelled-flag pattern from v1 is
 * what this replaces.
 *
 * CLIENT state (cart, wishlist, open drawers) stays in normal slices.
 */
export const api = createApi({
  reducerPath: 'api',
  baseQuery: fetchBaseQuery({ baseUrl: API_BASE }),
  // Cached data is kept for 2 minutes after the last component using it unmounts,
  // so going back to a listing is instant.
  keepUnusedDataFor: 120,
  tagTypes: ['Product', 'Reviews', 'Order', 'Me', 'MyOrders'],
  endpoints: (build) => ({
    getSettings: build.query({ query: () => 'settings', keepUnusedDataFor: 3600 }),
    getCategories: build.query({ query: () => 'categories', keepUnusedDataFor: 3600 }),
    getCollections: build.query({ query: () => 'collections', keepUnusedDataFor: 3600 }),
    getCollection: build.query({ query: (slug) => `collections/${slug}` }),

    getProducts: build.query({
      query: (params) => ({ url: 'products', params: cleanParams(params) }),
      providesTags: ['Product'],
    }),
    getProduct: build.query({
      query: (slug) => `products/${slug}`,
      providesTags: (result, error, slug) => [{ type: 'Product', id: slug }],
    }),
    getSimilar: build.query({ query: (slug) => `products/${slug}/similar` }),

    getReviews: build.query({
      query: ({ slug, page = 1, sort = 'newest' }) => ({ url: `products/${slug}/reviews`, params: { page, sort } }),
      providesTags: (result, error, { slug }) => [{ type: 'Reviews', id: slug }],
    }),
    addReview: build.mutation({
      query: ({ slug, ...body }) => ({ url: `products/${slug}/reviews`, method: 'POST', body }),
      // A new review changes the review list AND the product's rating, so both refetch.
      invalidatesTags: (result, error, { slug }) => [
        { type: 'Reviews', id: slug },
        { type: 'Product', id: slug },
      ],
    }),

    suggest: build.query({ query: (q) => ({ url: 'search/suggest', params: { q } }) }),
    getCoupons: build.query({ query: () => 'coupons', keepUnusedDataFor: 600 }),
    checkDelivery: build.query({ query: (pincode) => `delivery/${pincode}` }),

    quote: build.query({
      query: (body) => ({ url: 'orders/quote', method: 'POST', body }),
      keepUnusedDataFor: 0, // prices/stock must be fresh, never served from an old cache
    }),
    placeOrder: build.mutation({
      query: ({ idempotencyKey, ...body }) => ({
        url: 'orders',
        method: 'POST',
        body,
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
      // Stock and sold counts changed, so cached listings are now stale; a
      // signed-in shopper's order list has a new order.
      invalidatesTags: ['Product', 'MyOrders'],
    }),
    getOrder: build.query({
      query: (publicId) => `orders/${publicId}`,
      providesTags: (result, error, id) => [{ type: 'Order', id }],
    }),

    // ---- Online payments (Razorpay). The server decides the amount and
    // whether a payment counts; the browser only opens the pay window.
    getPaymentsConfig: build.query({ query: () => 'payments/config', keepUnusedDataFor: 3600 }),
    startPayment: build.mutation({
      query: (publicId) => ({ url: `payments/${publicId}/checkout`, method: 'POST' }),
    }),
    verifyPayment: build.mutation({
      query: ({ publicId, ...body }) => ({ url: 'payments/verify', method: 'POST', body }),
      invalidatesTags: (result, error, { publicId }) => [{ type: 'Order', id: publicId }, 'MyOrders', 'Product'],
    }),

    notifyMe: build.mutation({
      query: (body) => ({ url: 'stock-notifications', method: 'POST', body }),
    }),

    // ---- Accounts. The session is an HttpOnly cookie the browser sends by
    // itself (same origin): no token is ever held in JavaScript or Redux.
    getMe: build.query({ query: () => 'auth/me', providesTags: ['Me'] }),
    requestCode: build.mutation({
      query: (email) => ({ url: 'auth/request-code', method: 'POST', body: { email } }),
    }),
    verifyCode: build.mutation({
      query: (body) => ({ url: 'auth/verify', method: 'POST', body }),
      invalidatesTags: ['Me', 'MyOrders'],
    }),
    logout: build.mutation({
      query: () => ({ url: 'auth/logout', method: 'POST' }),
      invalidatesTags: ['Me', 'MyOrders'],
    }),
    updateProfile: build.mutation({
      query: (body) => ({ url: 'account', method: 'PATCH', body }),
      invalidatesTags: ['Me'],
    }),
    getMyOrders: build.query({ query: () => 'account/orders', providesTags: ['MyOrders'], keepUnusedDataFor: 0 }),
    getMyWishlist: build.query({ query: () => 'account/wishlist', keepUnusedDataFor: 0 }),
    saveWishlist: build.mutation({
      query: (ids) => ({ url: 'account/wishlist', method: 'PUT', body: { ids } }),
    }),
    deleteAccount: build.mutation({
      query: (confirmEmail) => ({ url: 'account', method: 'DELETE', body: { confirmEmail } }),
      invalidatesTags: ['Me', 'MyOrders'],
    }),

    // ---- AI agents
    getAssistantStatus: build.query({ query: () => 'assistant/status', keepUnusedDataFor: 3600 }),
    // A mutation, not a query: each message is a new, uncached request.
    askAssistant: build.mutation({
      query: (messages) => ({ url: 'assistant/chat', method: 'POST', body: { messages } }),
    }),

    // ---- Admin (token sent per request; never stored in Redux)
    getInventory: build.query({
      query: ({ token, days = 30 }) => ({
        url: 'admin/inventory',
        params: { days },
        headers: { Authorization: `Bearer ${token}` },
      }),
      keepUnusedDataFor: 0,
    }),
    askAnalyst: build.mutation({
      query: ({ token, messages, days }) => ({
        url: 'admin/inventory/analyst',
        method: 'POST',
        body: { messages, days },
        headers: { Authorization: `Bearer ${token}` },
      }),
    }),
  }),
})

/** Drop empty values and join arrays, so the URL stays clean and the cache key stable. */
export function cleanParams(params = {}) {
  const out = {}
  for (const [key, value] of Object.entries(params)) {
    if (value == null || value === '' || value === false) continue
    if (Array.isArray(value)) {
      if (value.length) out[key] = value.join(',')
    } else {
      out[key] = value
    }
  }
  return out
}

/** Pull a readable message out of an RTK Query error. */
export function errorMessage(error, fallback = 'Something went wrong. Please try again.') {
  if (!error) return null
  if (error.status === 'FETCH_ERROR') return 'Cannot reach the store. Check your connection.'
  return error.data?.error ?? fallback
}

export const {
  useGetPaymentsConfigQuery,
  useStartPaymentMutation,
  useVerifyPaymentMutation,
  useGetMeQuery,
  useRequestCodeMutation,
  useVerifyCodeMutation,
  useLogoutMutation,
  useUpdateProfileMutation,
  useGetMyOrdersQuery,
  useLazyGetMyWishlistQuery,
  useSaveWishlistMutation,
  useDeleteAccountMutation,
  useGetSettingsQuery,
  useGetCategoriesQuery,
  useGetCollectionsQuery,
  useGetCollectionQuery,
  useGetProductsQuery,
  useGetProductQuery,
  useGetSimilarQuery,
  useGetReviewsQuery,
  useAddReviewMutation,
  useSuggestQuery,
  useGetCouponsQuery,
  useLazyCheckDeliveryQuery,
  useQuoteQuery,
  usePlaceOrderMutation,
  useGetOrderQuery,
  useNotifyMeMutation,
  useGetAssistantStatusQuery,
  useAskAssistantMutation,
  useGetInventoryQuery,
  useAskAnalystMutation,
} = api
