import { parseLeadingSkillCommands } from "./skill-commands";

const MAX_LABEL_LENGTH = 80;

/**
 * The session label for a session's first turn, in one place: the first
 * prompt's text, with leading skill commands stripped, its first line,
 * capped at 80 characters. `undefined` when nothing label-worthy remains
 * (an attachment-only first message, whitespace).
 *
 * Shared by the run route, the detached initial run in `actions.ts` and the
 * header, which names a session before its label is stored.
 */
export function labelFromFirstPrompt(promptText: string): string | undefined {
  const label = parseLeadingSkillCommands(promptText)
    .text.trim()
    .split("\n")[0]
    ?.slice(0, MAX_LABEL_LENGTH);
  return label || undefined;
}

/**
 * How a stored label reads on screen. Labels are raw prompt text cut without a
 * mark, so this drops a leading Markdown heading and shows where text is
 * missing.
 */
export function sessionTitle(label: string): string {
  const title = label.replace(/^#{1,6}\s+/, "").trim();
  if (!title) return label;
  return label.length >= MAX_LABEL_LENGTH ? `${title}…` : title;
}
