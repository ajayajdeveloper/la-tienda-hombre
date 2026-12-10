import { useEffect, useRef } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { useGetMeQuery, useLazyGetMyWishlistQuery, useSaveWishlistMutation } from '../../store/apiSlice.js'
import { replaceWishlist, selectWishlistIds } from '../../store/wishlistSlice.js'

/**
 * Keeps the wishlist the same on every device for a signed-in shopper.
 * Renders nothing.
 *
 * - On sign-in (or page load while signed in): merge this device's list with
 *   the account's (device first, so what you just added stays on top), save
 *   the merged list, and show it.
 * - After that: each change is saved to the account, half a second after the
 *   last click.
 * Signed out, the wishlist stays only in this browser, as before.
 */
export default function AccountSync() {
  const { data: me } = useGetMeQuery()
  const userId = me?.user?.id ?? null
  const ids = useSelector(selectWishlistIds)
  const dispatch = useDispatch()
  const [fetchWishlist] = useLazyGetMyWishlistQuery()
  const [saveWishlist] = useSaveWishlistMutation()
  // The user whose lists have been merged; until then, don't save (the
  // device list alone would overwrite the account's).
  const mergedFor = useRef(null)
  const lastSaved = useRef(null)

  useEffect(() => {
    if (!userId) {
      mergedFor.current = null
      return
    }
    if (mergedFor.current === userId) return
    let cancelled = false
    ;(async () => {
      try {
        const server = await fetchWishlist().unwrap()
        const merged = [...new Set([...ids, ...server.ids])]
        const saved = await saveWishlist(merged).unwrap()
        if (cancelled) return
        lastSaved.current = saved.ids.join(',')
        mergedFor.current = userId
        dispatch(replaceWishlist(saved.ids))
      } catch {
        // Offline or signed out meanwhile: the device list still works; try again next load.
      }
    })()
    return () => {
      cancelled = true
    }
    // `ids` is read once at merge time on purpose; later changes are handled below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, fetchWishlist, saveWishlist, dispatch])

  useEffect(() => {
    if (!userId || mergedFor.current !== userId) return
    const key = ids.join(',')
    if (key === lastSaved.current) return
    const timer = setTimeout(() => {
      lastSaved.current = key
      saveWishlist(ids)
    }, 500)
    return () => clearTimeout(timer)
  }, [ids, userId, saveWishlist])

  return null
}
