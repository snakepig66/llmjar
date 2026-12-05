import { Outlet, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/console/listings')({
  component: ListingsLayout,
})

/**
 * 分享: one route for both states. Buyers see the agreement step, active
 * sellers see their channels; see SellerListingsPage.
 */
function ListingsLayout() {
  return <Outlet />
}
