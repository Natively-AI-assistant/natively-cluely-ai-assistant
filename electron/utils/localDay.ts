/**
 * The user's calendar day, YYYY-MM-DD. toISOString gives the UTC day: until
 * 2026-12-24 an evening meeting in America was dated the next day in Salesforce
 * and in file names, a morning one in Asia or Australia the day before.
 */
export function localDay(ms: number): string {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
