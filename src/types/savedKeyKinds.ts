// Which kinds of Natively key are saved on this computer. Never a key itself.
export interface SavedKeyKinds {
  /** A monthly, yearly or one-time plan's key. False too when the server could not say. */
  plan: boolean
  /** A pack's key. */
  pack: boolean
  /** A licence or key here has Natively Pro on (a running trial does not count). */
  premium: boolean
  /** Changes when a saved key does, and says nothing about the key. */
  mark: string
}
