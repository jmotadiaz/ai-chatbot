import type { CommentAnchor } from "coding-agent/protocol";

export type CommentAnchorRelocation =
  | {
      status: "anchored";
      startLine: number;
      endLine: number;
      movedFrom?: number;
    }
  | { status: "outdated" };

export interface RelocatableAnchor {
  startLine: number;
  endLine: number;
  excerpt: string;
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/**
 * Split an excerpt into its source lines. A single trailing newline is not a
 * line of its own (it only terminates the last one); a trailing blank line
 * still counts when the excerpt ends with two newlines.
 */
function excerptLines(excerpt: string): string[] {
  const lines = normalizeNewlines(excerpt).split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function findClosestStart(
  haystack: readonly string[],
  needles: readonly string[],
  originalStartLine: number,
  matches: (fileLine: string, excerptLine: string) => boolean,
): number | null {
  const span = needles.length;
  if (span === 0 || span > haystack.length) return null;
  let best: { startLine: number; distance: number } | null = null;
  for (let i = 0; i <= haystack.length - span; i += 1) {
    let matchesAll = true;
    for (let offset = 0; offset < span; offset += 1) {
      if (!matches(haystack[i + offset]!, needles[offset]!)) {
        matchesAll = false;
        break;
      }
    }
    if (!matchesAll) continue;
    const startLine = i + 1;
    const distance = Math.abs(startLine - originalStartLine);
    if (
      best === null ||
      distance < best.distance ||
      (distance === best.distance && startLine < best.startLine)
    ) {
      best = { startLine, distance };
    }
  }
  return best?.startLine ?? null;
}

/**
 * Follow a file Comment Anchor to its current line range in the file content.
 *
 * Order (spec D7): original position, exact whole-line displacement, then
 * exact line-by-line match ignoring indentation. Trivial single-line fragments
 * (`<= 3` trimmed characters, e.g. `}`, `{`, `);` or an empty line) never move:
 * when the original position no longer matches they become outdated instead of
 * jumping to another unrelated occurrence. A missing/unknown file (`null`)
 * also makes every thread outdated.
 */
export function relocateCommentAnchor(
  anchor: RelocatableAnchor | CommentAnchor,
  fullFileContent: string | null,
): CommentAnchorRelocation {
  if (fullFileContent === null) return { status: "outdated" };

  const lines = excerptLines(anchor.excerpt);
  const fileLines = normalizeNewlines(fullFileContent).split("\n");
  const originalStartLine = anchor.startLine;
  const span = lines.length;

  // Step 1: the fragment is still at its original position.
  const originalIndex = originalStartLine - 1;
  if (
    span > 0 &&
    originalIndex >= 0 &&
    originalIndex + span <= fileLines.length &&
    lines.every((line, offset) => fileLines[originalIndex + offset] === line)
  ) {
    return {
      status: "anchored",
      startLine: originalStartLine,
      endLine: originalStartLine + span - 1,
    };
  }

  // Trivial guard: a single line of <= 3 trimmed characters is too ambiguous
  // to relocate safely (spec D7).
  if (span === 1 && lines[0]!.trim().length <= 3) {
    return { status: "outdated" };
  }

  // Step 2: exact whole-line match, closest to the original start line.
  const exactStart = findClosestStart(
    fileLines,
    lines,
    originalStartLine,
    (fileLine, excerptLine) => fileLine === excerptLine,
  );
  if (exactStart !== null) {
    return {
      status: "anchored",
      startLine: exactStart,
      endLine: exactStart + span - 1,
      ...(exactStart !== originalStartLine
        ? { movedFrom: originalStartLine }
        : {}),
    };
  }

  // Step 3: indentation-only changes, exact match after trimming each line.
  const trimmedStart = findClosestStart(
    fileLines,
    lines,
    originalStartLine,
    (fileLine, excerptLine) => fileLine.trim() === excerptLine.trim(),
  );
  if (trimmedStart !== null) {
    return {
      status: "anchored",
      startLine: trimmedStart,
      endLine: trimmedStart + span - 1,
      ...(trimmedStart !== originalStartLine
        ? { movedFrom: originalStartLine }
        : {}),
    };
  }

  return { status: "outdated" };
}
