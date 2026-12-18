// What the main process tells the launcher about a checkout link that just
// opened in the browser: no URL, no price.
export interface OpenedCheckout {
  /** The product (CHECKOUT_PRODUCTS), or null when this build does not know it. */
  product: string | null
}
