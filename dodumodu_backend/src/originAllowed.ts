// The CORS allowlist rule, shared by CORS (app.ts) and the order endpoint's origin gate (config/orderApi.ts).
// Kept in its own file so neither has to import the app (which imports the routes).
export function isOriginAllowed(origin: string, allowedOrigins: string | undefined): boolean {
  if (!origin) return false;
  const entries = (allowedOrigins ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  return entries.some((entry) => {
    if (entry.startsWith("*.")) {
      const suffix = entry.slice(1); // "*.pages.dev" -> ".pages.dev"
      return origin.length > suffix.length && origin.endsWith(suffix);
    }
    return origin === entry;
  });
}
