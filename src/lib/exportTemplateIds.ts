/**
 * Export profile and template identifiers, split out of exportTemplates.ts so
 * settingsStore (loaded at startup) does not pull the ~40 kB template CSS into
 * the entry chunk. exportTemplates.ts re-exports everything here.
 */
import { uniqueId } from "./uniqueId";

export type ExportProfileId =
  | "notion-html"
  | "slack-html"
  | "email-html"
  | "github-markdown"
  | "confluence-wiki"
  | "slack-rich-markdown";

/**
 * The set of profile ids that are enabled by default when the user has not
 * configured per-profile toggles in their settings.  All 6 profiles are
 * enabled out of the box; users may disable individual profiles via
 * Settings → Export Profiles.
 */
export const ALL_PROFILE_IDS: readonly ExportProfileId[] = [
  "notion-html",
  "slack-html",
  "email-html",
  "github-markdown",
  "confluence-wiki",
  "slack-rich-markdown",
] as const;

/** ID sentinel meaning "no template — use base styles only". */
export const NO_TEMPLATE_ID = "none";

/**
 * Generate a new unique id for a user-created template.
 * Uses crypto.randomUUID when available, falls back to a timestamped
 * CSPRNG token from {@link uniqueId}.
 */
export function newTemplateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `user-${crypto.randomUUID()}`;
  }
  return uniqueId("user-", 6);
}
