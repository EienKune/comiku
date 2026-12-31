/**
 * The pg adapter interprets timestamp text as UTC. Make that true for every
 * connection (including replacement pool clients), keeping other startup options.
 * Business calendars still apply their own timezone to the resulting instant.
 */
export function utcDatabaseUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  const options = url.searchParams.get("options")?.trim();
  url.searchParams.set(
    "options",
    [options, "-c TimeZone=UTC"].filter(Boolean).join(" "),
  );
  return url.toString();
}
