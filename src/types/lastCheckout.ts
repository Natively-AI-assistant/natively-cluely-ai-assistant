// The last checkout link this install opened, as the main process remembers it
// (FunnelTelemetry), for the "what stopped you from buying?" survey card.
// Enums, a timestamp and a yes/no: no URL, no price, no free text.
export interface LastCheckout {
  /** When the checkout link was opened (ms since epoch). */
  at: number
  /** The product it was for (CHECKOUT_PRODUCTS), or null when the link named none. */
  product: string | null
  /** The screen it was opened from (SURFACES). */
  surface: string
  /** The install already had a paid plan (api, pro or api_pro) at that moment. */
  paidAtCheckout: boolean
}
