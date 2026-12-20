/**
 * Describes an error without its message. AI and API errors can carry the
 * prompt or response they failed on, which here means private conversations.
 */
export function errorLabel(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const { statusCode, code } = error as { statusCode?: unknown; code?: unknown };
  const detail = [statusCode, code].find((v) => typeof v === "number" || typeof v === "string");
  return detail === undefined ? error.name : `${error.name} (${detail})`;
}
