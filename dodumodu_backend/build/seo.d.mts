export type SeoIssue = { code: string; field: string; message: string; fix: string }
export type SeoAuditResult = { score: number; grade: string; errors: SeoIssue[]; warnings: SeoIssue[]; passed: string[]; title: string; description: string }
export const AVAILABILITY: string[]
export function seoSettings(snapshot: unknown): { focusKeyword: string; brand: string; gtin: string; mpn: string; availability: string; noindex: boolean }
export function effectiveMeta(snapshot: unknown): { title: string; description: string }
export function structuredData(snapshot: unknown, opts: { canonicalUrl: string; siteUrl: string; imageUrls: string[] }): string
export function seoAudit(snapshot: unknown): SeoAuditResult
export function pageSeoFacts(snapshot: unknown, siteUrl: string, opts?: { deliveryBase?: string }): { lastmod?: string; images: string[]; noindex: boolean }
