export declare function normalizeContactEmail(raw: unknown): string | null;
export declare function contactEmailLooksWrong(raw: unknown): boolean;
export declare function asReviewIdentityKind(value: unknown): 'key' | 'licence' | 'none' | null;
export declare function contactEmailForSubmit(raw: unknown, identityKind: unknown): string | undefined;
