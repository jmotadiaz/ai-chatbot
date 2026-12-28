"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { PromptSummary, SessionSummary } from "coding-agent/client";
import type { ThinkingLevel } from "@/lib/features/foundation-model/config";
import type {
  CodingAgentBootstrap,
  CodingAgentCapabilities,
} from "@/lib/features/code/types";
import type { CodingAgentSkill } from "@/lib/features/code/skills/types";

/**
 * The metadata a coding-agent session view consumes, in the shape consumers
 * read it (arrays always present, errors as strings). `capabilities` comes
 * from one `/capabilities` request: the server render answers what it could,
 * and the hook re-asks — in a single request — only when something arrived
 * unresolved.
 */
export interface SessionCapabilitiesData {
  /** The session's model once resolved; null while it is being resolved. */
  modelId: string | null;
  skills: CodingAgentSkill[];
  isLoadingSkills: boolean;
  skillsError: string | null;
  prompts: PromptSummary[];
  sessions: SessionSummary[];
  isLoadingPrompts: boolean;
  promptsError: string | null;
}

/**
 * What the hook instance adds for the view that owns it: the picker state and
 * the reasoning level, both kept client-side and travelling with the prompt.
 */
export interface SessionCapabilities extends SessionCapabilitiesData {
  isLoadingModel: boolean;
  setModelId: (modelId: string) => void;
  /** Reasoning level that will apply on the next turn; null until known. */
  level: ThinkingLevel | null;
  setLevel: (level: ThinkingLevel) => void;
}

/** Degrades to empty when a consumer renders without a provider. */
export const EMPTY_SESSION_CAPABILITIES: SessionCapabilitiesData = {
  modelId: null,
  skills: [],
  isLoadingSkills: false,
  skillsError: null,
  prompts: [],
  sessions: [],
  isLoadingPrompts: false,
  promptsError: null,
};

export const IDLE_SESSION_CAPABILITIES: SessionCapabilities = {
  ...EMPTY_SESSION_CAPABILITIES,
  isLoadingModel: false,
  setModelId: () => {},
  level: null,
  setLevel: () => {},
};

export interface UseCodingAgentSessionCapabilitiesArgs {
  sessionId: string;
  /**
   * What the server render resolved. Every field follows the bootstrap's
   * tri-state convention (`null` = could not ask; a value — even "no model
   * yet" or an empty list — is an answer). A bootstrap with every field
   * resolved triggers no request at all; anything unresolved triggers one
   * `/capabilities` request, whatever the number of missing data.
   */
  bootstrap?: CodingAgentBootstrap;
  /** Picker fallback while/unless the session resolves a model of its own. */
  fallbackModelId: string;
  /** Catalog default reasoning level for a model id (the page's map). */
  defaultLevelForModel?: (modelId: string) => ThinkingLevel | undefined;
}

/** True when the server render answered every datum (an answer, even empty). */
function fullySeeded(bootstrap: CodingAgentBootstrap): boolean {
  return (
    bootstrap.modelId !== null &&
    bootstrap.thinking !== null &&
    bootstrap.skills !== null &&
    bootstrap.prompts !== null &&
    bootstrap.promptSessions !== null
  );
}

/**
 * One hook for the session's metadata, replacing the four per-datum hooks
 * (model, thinking level, skills, prompts) and their four GET routes.
 *
 * The seeds come from the server render's bootstrap; whatever arrived
 * unresolved is re-asked once, in a single `/capabilities` request, and each
 * datum maps its failure the way its old hook did: the model falls back,
 * the thinking level keeps the catalog default, and skills/prompts surface
 * their "could not be loaded" errors.
 */
export function useCodingAgentSessionCapabilities({
  sessionId,
  bootstrap,
  fallbackModelId,
  defaultLevelForModel,
}: UseCodingAgentSessionCapabilitiesArgs): SessionCapabilities {
  // The seeds are fixed at mount: they describe the session this view was
  // rendered for. Navigating to another session leaves them behind and the
  // fetch takes over again.
  const seedRef = useRef(bootstrap);
  const seed = seedRef.current;
  // The session the seeds answer for: only its data count as resolved. A
  // session navigated to later starts empty and goes through the fetch.
  const seedSessionRef = useRef(sessionId);

  const [modelId, setModelIdState] = useState<string | null>(
    // An answered "no model yet" is still an answer: go to the fallback
    // without asking again.
    seed?.modelId ? (seed.modelId.modelId ?? fallbackModelId) : null,
  );
  const [level, setLevelState] = useState<ThinkingLevel | null>(
    seed?.thinking?.level ?? null,
  );
  const [skills, setSkills] = useState<CodingAgentSkill[]>(seed?.skills ?? []);
  const [prompts, setPrompts] = useState<PromptSummary[]>(seed?.prompts ?? []);
  const [sessions, setSessions] = useState<SessionSummary[]>(
    seed?.promptSessions ?? [],
  );
  const [isLoadingSkills, setIsLoadingSkills] = useState(false);
  const [isLoadingPrompts, setIsLoadingPrompts] = useState(false);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [promptsError, setPromptsError] = useState<string | null>(null);

  // A level already resolved by the server must not be lost when the model is
  // resolved for the first time: that first pass through the effect below
  // would overwrite it with the catalog default. It is consumed only once, so
  // a later model change does reset to the default, as always. A level the
  // user picked while no model was known yet is protected the same way.
  const pendingSeedRef = useRef(seed?.thinking?.level != null);
  const userLevelRef = useRef(false);
  // Anything that sets the level after the request starts (choosing a model,
  // choosing a level) invalidates its thinking answer: the request describes
  // the session as it was, and by then that is no longer what the user sees.
  const seedTokenRef = useRef(0);
  const previousModelIdRef = useRef<string | null>(null);
  // Which session the seeds answered for; null when any datum arrived
  // unresolved, so the one capabilities request has to fill it in.
  const fetchedSessionRef = useRef<string | null>(
    seed && fullySeeded(seed) ? sessionId : null,
  );

  // Model change: the session's level belongs to the previous model, so it is
  // discarded and the new model's default is shown (which is exactly what the
  // worker will apply when sending).
  useEffect(() => {
    if (!modelId) return;
    const previousModelId = previousModelIdRef.current;
    previousModelIdRef.current = modelId;
    if (previousModelId === modelId) return;
    if (
      previousModelId === null &&
      (pendingSeedRef.current || userLevelRef.current)
    ) {
      pendingSeedRef.current = false;
      userLevelRef.current = false;
      return;
    }
    if (previousModelId !== null) seedTokenRef.current += 1;
    setLevelState(defaultLevelForModel?.(modelId) ?? null);
  }, [modelId, defaultLevelForModel]);

  useEffect(() => {
    if (fetchedSessionRef.current === sessionId) return;
    fetchedSessionRef.current = sessionId;
    // The seeds answer the session this view was rendered for; the response
    // is applied only to the data that arrived unresolved.
    const seeded = seedSessionRef.current === sessionId ? seedRef.current : null;
    const modelSeeded = seeded?.modelId != null;
    const thinkingSeeded = seeded?.thinking != null;
    const skillsSeeded = seeded?.skills != null;
    const promptsSeeded =
      seeded?.prompts != null && seeded.promptSessions != null;
    let cancelled = false;
    if (!modelSeeded) setModelIdState(null);
    if (!skillsSeeded) {
      setIsLoadingSkills(true);
      setSkillsError(null);
    }
    if (!promptsSeeded) {
      setIsLoadingPrompts(true);
      setPromptsError(null);
    }

    const token = seedTokenRef.current;
    const load = async () => {
      try {
        const response = await fetch(
          `/api/agent/code/sessions/${encodeURIComponent(sessionId)}/capabilities`,
        );
        if (!response.ok) {
          throw new Error(
            `Failed to load session capabilities: ${response.status}`,
          );
        }
        const data = (await response.json()) as CodingAgentCapabilities;
        if (cancelled) return;
        if (!modelSeeded) {
          setModelIdState(data.model?.modelId ?? fallbackModelId);
        }
        if (
          !thinkingSeeded &&
          data.thinking &&
          data.thinking.level != null &&
          token === seedTokenRef.current
        ) {
          // The thinking answer lands together with the model: mark it as a
          // pending seed so the model-resolution effect above keeps it instead
          // of resetting to the catalog default. A null level is also an
          // answer — "this session never ran" — and the catalog default wins.
          pendingSeedRef.current = true;
          setLevelState(data.thinking.level);
        }
        if (!skillsSeeded) {
          if (data.skills) {
            setSkills(data.skills);
            setSkillsError(null);
          } else {
            setSkillsError("Skills could not be loaded.");
          }
        }
        if (!promptsSeeded) {
          if (data.prompts && data.promptSessions) {
            setPrompts(data.prompts);
            setSessions(data.promptSessions);
            setPromptsError(null);
          } else {
            setPromptsError("Prompts could not be loaded.");
          }
        }
      } catch {
        if (cancelled) return;
        if (!modelSeeded) setModelIdState(fallbackModelId);
        if (!skillsSeeded) setSkillsError("Skills could not be loaded.");
        if (!promptsSeeded) setPromptsError("Prompts could not be loaded.");
      } finally {
        if (!cancelled) {
          if (!skillsSeeded) setIsLoadingSkills(false);
          if (!promptsSeeded) setIsLoadingPrompts(false);
        }
      }
    };
    void load();

    return () => {
      cancelled = true;
    };
  }, [sessionId, fallbackModelId]);

  const setModelId = useCallback((next: string) => setModelIdState(next), []);
  const setLevel = useCallback((next: ThinkingLevel) => {
    seedTokenRef.current += 1;
    userLevelRef.current = true;
    setLevelState(next);
  }, []);

  return {
    modelId,
    isLoadingModel: modelId === null,
    setModelId,
    level,
    setLevel,
    skills,
    isLoadingSkills,
    skillsError,
    prompts,
    sessions,
    isLoadingPrompts,
    promptsError,
  };
}

const SessionCapabilitiesContext =
  createContext<SessionCapabilitiesData | null>(null);

/**
 * Serves the session's metadata to views outside the hook instance's subtree
 * — the Markdown-to-session modal on the file-browser page, whose own server
 * render resolved the same profile with the same bridge readers the chat page
 * uses. Provided on both pages; consumers degrade to empty without one.
 */
export const SessionCapabilitiesProvider: React.FC<{
  value: SessionCapabilitiesData;
  children: ReactNode;
}> = ({ value, children }) => (
  <SessionCapabilitiesContext.Provider value={value}>
    {children}
  </SessionCapabilitiesContext.Provider>
);

export function useSessionCapabilities(): SessionCapabilitiesData {
  return useContext(SessionCapabilitiesContext) ?? EMPTY_SESSION_CAPABILITIES;
}

/**
 * The server-rendered profile in the shape consumers read. Unlike the hook's
 * live state there is nothing left to load: every null field is a failed
 * lookup, surfaced as the same error the old per-datum hooks showed.
 */
export function capabilitiesDataFromProfile(
  profile: CodingAgentCapabilities,
): SessionCapabilitiesData {
  return {
    modelId: profile.model?.modelId ?? null,
    skills: profile.skills ?? [],
    isLoadingSkills: false,
    skillsError: profile.skills === null ? "Skills could not be loaded." : null,
    prompts: profile.prompts ?? [],
    sessions: profile.promptSessions ?? [],
    isLoadingPrompts: false,
    promptsError:
      profile.prompts === null || profile.promptSessions === null
        ? "Prompts could not be loaded."
        : null,
  };
}
