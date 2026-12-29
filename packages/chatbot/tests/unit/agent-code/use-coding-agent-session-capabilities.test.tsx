/** @vitest-environment jsdom */
import { describe, it, expect, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { PromptSummary, SessionSummary } from "coding-agent/client";
import { setupMswServer } from "../../helpers/msw-server";
import type { ThinkingLevel } from "@/lib/features/foundation-model/config";
import {
  useCodingAgentSessionCapabilities,
  capabilitiesDataFromProfile,
  EMPTY_SESSION_CAPABILITIES,
  SessionCapabilitiesProvider,
  useSessionCapabilities,
} from "@/lib/features/code/hooks/use-coding-agent-session-capabilities";
import type {
  CodingAgentBootstrap,
  CodingAgentCapabilities,
} from "@/lib/features/code/types";
import type { CodingAgentSkill } from "@/components/code/skills-panel";

const capabilitiesUrl = "*/api/agent/code/sessions/s1/capabilities";
let requestCount = 0;
let requestedUrl: string | undefined;
let requestGate: Promise<void> | null = null;
let releaseRequest: (() => void) | null = null;

const SKILLS: CodingAgentSkill[] = [
  { name: "brainstorming", description: "Explore the problem space" },
  { name: "test-driven-development", description: "Red, green, refactor" },
];

const PROMPTS: PromptSummary[] = [
  { name: "code-review-session", description: "Review a session", inputs: [] },
];
const SESSIONS: SessionSummary[] = [{ sessionId: "s1", label: "Session A" }];

const PROFILE: CodingAgentCapabilities = {
  model: { modelId: "Deepseek v4 Pro" },
  thinking: { level: "high" },
  skills: SKILLS,
  prompts: PROMPTS,
  promptSessions: SESSIONS,
};

const server = setupMswServer(
  http.get(capabilitiesUrl, async ({ request }) => {
    requestCount += 1;
    requestedUrl = request.url;
    if (requestGate) await requestGate;
    return HttpResponse.json(PROFILE);
  }),
);

const defaultLevelForModel = (modelId: string): ThinkingLevel | undefined =>
  ({ "Deepseek v4 Pro": "xhigh", "Kimi K2.7 Code": "high" })[
    modelId
  ] as ThinkingLevel | undefined;

function bootstrapFixture(
  overrides: Partial<CodingAgentBootstrap> = {},
): CodingAgentBootstrap {
  return {
    label: null,
    snapshot: null,
    modelId: { modelId: "Deepseek v4 Pro" },
    thinking: { level: "low" },
    skills: SKILLS,
    prompts: PROMPTS,
    promptSessions: SESSIONS,
    ...overrides,
  };
}

describe("useCodingAgentSessionCapabilities", () => {
  beforeEach(() => {
    requestCount = 0;
    requestedUrl = undefined;
    requestGate = null;
    releaseRequest = null;
  });

  it("does not fetch for a fully seeded session", async () => {
    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        bootstrap: bootstrapFixture(),
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    expect(result.current.modelId).toBe("Deepseek v4 Pro");
    expect(result.current.isLoadingModel).toBe(false);
    expect(result.current.level).toBe("low");
    expect(result.current.skills).toEqual(SKILLS);
    expect(result.current.prompts).toEqual(PROMPTS);
    expect(result.current.sessions).toEqual(SESSIONS);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requestCount).toBe(0);
  });

  it("makes exactly one request when a datum arrived unresolved", async () => {
    // An answered "no model yet" (tri-state) is still an answer for the model
    // datum, but the skills left unresolved: one request fills the gap.
    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        bootstrap: bootstrapFixture({
          modelId: { modelId: null },
          skills: null,
        }),
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    await waitFor(() => expect(result.current.skills).toEqual(SKILLS));
    expect(requestCount).toBe(1);
    expect(new URL(requestedUrl!).pathname).toBe(
      "/api/agent/code/sessions/s1/capabilities",
    );
    // The model seed is kept — "no model yet" resolves to the fallback — and
    // so is the seeded thinking level; only the unresolved datum is filled in.
    expect(result.current.modelId).toBe("Fallback");
    expect(result.current.level).toBe("low");
  });

  it("resolves everything the server render could not (worker down at render, recovered on the client)", async () => {
    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    expect(result.current.isLoadingModel).toBe(true);
    await waitFor(() =>
      expect(result.current).toMatchObject({
        modelId: "Deepseek v4 Pro",
        level: "high",
        skills: SKILLS,
        prompts: PROMPTS,
        sessions: SESSIONS,
        skillsError: null,
        promptsError: null,
        isLoadingSkills: false,
        isLoadingPrompts: false,
      }),
    );
    expect(requestCount).toBe(1);
  });

  it("maps each datum's failure the way its old hook did", async () => {
    server.use(
      http.get(capabilitiesUrl, () =>
        HttpResponse.json({
          model: null,
          thinking: null,
          skills: null,
          prompts: null,
          promptSessions: null,
        }),
      ),
    );

    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    await waitFor(() =>
      expect(result.current.isLoadingSkills).toBe(false),
    );
    expect(result.current.modelId).toBe("Fallback");
    expect(result.current.skillsError).toBe("Skills could not be loaded.");
    expect(result.current.promptsError).toBe("Prompts could not be loaded.");
    // A failed thinking lookup keeps the catalog default instead of guessing.
    expect(result.current.level).toBeNull();
  });

  it("keeps the catalog default when the server answers 'this session never ran'", async () => {
    server.use(
      http.get(capabilitiesUrl, () =>
        HttpResponse.json({
          model: { modelId: "Deepseek v4 Pro" },
          thinking: { level: null },
          skills: [],
          prompts: [],
          promptSessions: [],
        }),
      ),
    );

    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    await waitFor(() => expect(result.current.isLoadingModel).toBe(false));
    expect(result.current.level).toBe("xhigh");
  });

  it("falls back to the fallback model on a failed request", async () => {
    server.use(
      http.get(
        capabilitiesUrl,
        () => new HttpResponse(null, { status: 500 }),
      ),
    );

    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    await waitFor(() => expect(result.current.isLoadingModel).toBe(false));
    expect(result.current.modelId).toBe("Fallback");
    expect(result.current.skillsError).toBe("Skills could not be loaded.");
    expect(result.current.promptsError).toBe("Prompts could not be loaded.");
  });

  it("treats an answered empty skills list as an answer, not a missing one", async () => {
    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        bootstrap: bootstrapFixture({ skills: [] }),
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    expect(result.current.skills).toEqual([]);
    expect(result.current.skillsError).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requestCount).toBe(0);
  });

  it("resets to the new model's default when the picker changes, without refetching", async () => {
    const { result, rerender } = renderHook(
      ({ fallbackModelId }) =>
        useCodingAgentSessionCapabilities({
          sessionId: "s1",
          fallbackModelId,
          defaultLevelForModel,
        }),
      { initialProps: { fallbackModelId: "Deepseek v4 Pro" } },
    );
    await waitFor(() => expect(result.current.level).toBe("high"));

    rerender({ fallbackModelId: "Kimi K2.7 Code" });
    // The user resolves the model with the picker: the session's level belongs
    // to the previous model, so the new model's default takes over.
    act(() => result.current.setModelId("Kimi K2.7 Code"));

    expect(result.current.level).toBe("high");
    expect(requestCount).toBe(1);
  });

  it("ignores the in-flight request's thinking answer once the user picked a level", async () => {
    requestGate = new Promise((resolve) => {
      releaseRequest = resolve;
    });

    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    act(() => result.current.setLevel("low"));
    await act(async () => {
      releaseRequest?.();
    });

    expect(result.current.level).toBe("low");
  });

  it("keeps the server-resolved level when the model resolves, without clobbering it with the catalog default", async () => {
    // Thinking seeded, skills not: the one request carries a thinking answer
    // that arrives together with the model it belongs to.
    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        bootstrap: bootstrapFixture({ thinking: { level: "low" }, skills: null }),
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );

    await waitFor(() => expect(result.current.isLoadingModel).toBe(false));
    expect(result.current.level).toBe("low");
    expect(requestCount).toBe(1);
  });

  it("sets the level locally with no request (it travels with the prompt)", async () => {
    const { result } = renderHook(() =>
      useCodingAgentSessionCapabilities({
        sessionId: "s1",
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      }),
    );
    await waitFor(() => expect(result.current.level).toBe("high"));

    act(() => result.current.setLevel("xhigh"));

    expect(result.current.level).toBe("xhigh");
    expect(requestCount).toBe(1);
  });

  it("serves two consumers of the same hook instance with one request", async () => {
    const readViaContext: CodingAgentSkill[] = [];
    const Probe: React.FC<{ onData: (skills: CodingAgentSkill[]) => void }> = ({
      onData,
    }) => {
      const data = useSessionCapabilities();
      onData(data.skills);
      return null;
    };

    let hookResult!: ReturnType<typeof useCodingAgentSessionCapabilities>;
    const Harness: React.FC = () => {
      hookResult = useCodingAgentSessionCapabilities({
        sessionId: "s1",
        fallbackModelId: "Fallback",
        defaultLevelForModel,
      });
      return (
        <SessionCapabilitiesProvider value={hookResult}>
          <Probe onData={(skills) => (readViaContext.length = skills.length)} />
          <Probe onData={(skills) => (readViaContext.length = skills.length)} />
        </SessionCapabilitiesProvider>
      );
    };
    const { render } = await import("@testing-library/react");
    render(<Harness />);

    await waitFor(() => expect(hookResult.isLoadingModel).toBe(false));
    // One hook instance, two consumers: the request is made once.
    expect(requestCount).toBe(1);
    expect(readViaContext).toHaveLength(SKILLS.length);
    expect(EMPTY_SESSION_CAPABILITIES.skills).toEqual([]);
  });

  it("derives consumer data from a server-rendered profile", () => {
    expect(capabilitiesDataFromProfile(PROFILE)).toEqual({
      modelId: "Deepseek v4 Pro",
      skills: SKILLS,
      isLoadingSkills: false,
      skillsError: null,
      prompts: PROMPTS,
      sessions: SESSIONS,
      isLoadingPrompts: false,
      promptsError: null,
    });

    const degraded: CodingAgentCapabilities = {
      model: null,
      thinking: null,
      skills: null,
      prompts: null,
      promptSessions: null,
    };
    expect(capabilitiesDataFromProfile(degraded)).toEqual({
      modelId: null,
      skills: [],
      isLoadingSkills: false,
      skillsError: "Skills could not be loaded.",
      prompts: [],
      sessions: [],
      isLoadingPrompts: false,
      promptsError: "Prompts could not be loaded.",
    });
  });
});
