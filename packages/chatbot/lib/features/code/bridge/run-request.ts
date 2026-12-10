import "server-only";
import {
  getDefaultThinkingLevel,
  isKnownModelId,
  isThinkingLevel,
  type ThinkingLevel,
} from "@/lib/features/foundation-model/config";
import { fetchPublicModelCatalog } from "@/lib/infrastructure/ai/catalog";
import { parseLeadingSkillCommands } from "@/lib/features/code/skill-commands";

export interface ResolvedRunRequest {
  /**
   * The model id as the worker should see it: the client's id when the
   * catalog still knows it, `undefined` when the id has been retired (a
   * retired id must not reach the worker).
   */
  piModelId: string | undefined;
  /**
   * The level the prompt carries when it is a valid one; otherwise the
   * model's catalog default, and `undefined` for an unknown model.
   */
  thinkingLevel: ThinkingLevel | undefined;
}

/**
 * What a run needs before it reaches the worker, decided in one place: the
 * effective thinking level and the catalog-accepted model.
 *
 * The reasoning control is lazy like the model picker: the level the UI is
 * showing travels with the prompt. Only when the client sends nothing (an
 * older client, or a run started elsewhere) do we fall back to the model's
 * catalog default. Shared by the run route and the detached initial run in
 * `actions.ts`.
 */
export async function resolveRunRequest(input: {
  modelId: string;
  /** The `thinkingLevel` the client carried on the request, verbatim. */
  requestedThinkingLevel?: unknown;
}): Promise<ResolvedRunRequest> {
  const catalog = await fetchPublicModelCatalog();
  // Single Gateway provider: Pi's id IS the catalog id, validated at runtime
  // (a retired id is not sent to the worker).
  const known = isKnownModelId(catalog, input.modelId);
  return {
    piModelId: known ? input.modelId : undefined,
    thinkingLevel: isThinkingLevel(input.requestedThinkingLevel)
      ? input.requestedThinkingLevel
      : known
        ? getDefaultThinkingLevel(catalog, input.modelId)
        : undefined,
  };
}

/**
 * The session label for a session's first turn, in one place: the first
 * prompt's text, with leading skill commands stripped, its first line,
 * capped at 80 characters. `undefined` when nothing label-worthy remains
 * (an attachment-only first message, whitespace).
 *
 * Shared by the run route and the detached initial run in `actions.ts`.
 */
export function labelFromFirstPrompt(promptText: string): string | undefined {
  const label = parseLeadingSkillCommands(promptText).text
    .trim()
    .split("\n")[0]
    ?.slice(0, 80);
  return label || undefined;
}
