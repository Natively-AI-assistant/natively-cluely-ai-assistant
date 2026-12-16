export declare const IP_COUNTRY_URL: string;
export declare const IP_COUNTRY_TIMEOUT_MS: number;
export declare function parseIpCountry(body: unknown): string | null;
export declare function createIpCountryLookup(opts?: {
  fetchImpl?: typeof fetch;
  url?: string;
  timeoutMs?: number;
}): () => Promise<string | null>;
