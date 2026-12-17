export declare const IP_COUNTRY_URL: string;
export declare const IP_COUNTRY_TIMEOUT_MS: number;
export declare function parseIpCountry(body: unknown): string | null;
export interface CheckoutGeo { country: string | null; noCheckout: string[] | null }
export declare function parseGeo(body: unknown): CheckoutGeo | null;
export declare function fetchCheckoutGeo(opts?: {
  fetchImpl?: typeof fetch;
  url?: string;
  timeoutMs?: number;
}): Promise<CheckoutGeo | null>;
export declare function createIpCountryLookup(opts?: {
  fetchImpl?: typeof fetch;
  url?: string;
  timeoutMs?: number;
}): () => Promise<string | null>;
