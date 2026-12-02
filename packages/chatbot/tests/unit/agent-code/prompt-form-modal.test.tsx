/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { PromptSummary, SessionSummary } from "coding-agent/client";
import { setupMswServer } from "../../helpers/msw-server";
import { PromptFormModal } from "@/components/code/prompt-form-modal";
import { ModelCatalogProvider } from "@/lib/features/foundation-model/model-catalog-context";
import { TEST_MODELS } from "@/tests/mocks/gateway/catalog";

const server = setupMswServer();

const promptWithSession: PromptSummary = {
  name: "review",
  description: "Review a session",
  inputs: [
    {
      name: "target_session",
      kind: "session",
      description: "Session",
      required: true,
    },
  ],
};

const sessions: SessionSummary[] = [
  { sessionId: "s1", label: "Session A" },
  { sessionId: "s2", label: "Session B" },
];

const promptWithModels: PromptSummary = {
  name: "implement-spec",
  description: "Implement a spec",
  inputs: [
    {
      name: "implementer",
      kind: "model",
      description: "Implementer model",
      required: true,
    },
    {
      name: "reviewer",
      kind: "model",
      description: "Reviewer model",
      required: true,
    },
  ],
};

function renderModelModal(overrides: { onInsert?: () => void } = {}) {
  return render(
    <ModelCatalogProvider catalog={TEST_MODELS}>
      <PromptFormModal
        prompt={promptWithModels}
        sessionId="current"
        sessions={sessions}
        open
        onClose={() => {}}
        onInsert={overrides.onInsert ?? (() => {})}
      />
    </ModelCatalogProvider>,
  );
}

function renderModal(overrides: { sessions?: SessionSummary[]; onInsert?: () => void } = {}) {
  return render(
    <PromptFormModal
      prompt={promptWithSession}
      sessionId="current"
      sessions={overrides.sessions ?? sessions}
      open
      onClose={() => {}}
      onInsert={overrides.onInsert ?? (() => {})}
    />,
  );
}

afterEach(() => {
  cleanup();
});

describe("PromptFormModal session input", () => {
  it("renders a select with the labeled sessions for kind session inputs", () => {
    renderModal();

    const select = screen.getByLabelText(/Session/) as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    const labels = Array.from(select.options).map((o) => o.textContent);
    expect(labels).toContain("Session A");
    expect(labels).toContain("Session B");
    const emptyOption = select.options[0];
    expect(emptyOption!.value).toBe("");
  });

  it("shows a hint and disables submit when there are no labeled sessions", () => {
    renderModal({ sessions: [] });

    expect(screen.getByText("No labeled sessions available")).toBeTruthy();
    // toBeDisabled is a jest-dom matcher, which is not registered in this
    // repo's vitest setup; assert the native property instead.
    expect(screen.getByRole("button", { name: "Insert" })).toHaveProperty("disabled", true);
  });

  it("submits the selected sessionId to the resolve API", async () => {
    let requestBody: unknown;
    server.use(
      http.post(
        "*/api/agent/code/sessions/current/prompts/resolve",
        async ({ request }) => {
          requestBody = await request.json();
          return HttpResponse.json({ text: "resolved" });
        },
      ),
    );
    const onInsert = vi.fn();

    renderModal({ onInsert });

    const select = screen.getByLabelText(/Session/) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "s2" } });
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));

    await waitFor(() => expect(onInsert).toHaveBeenCalledWith("resolved"));
    expect(requestBody).toEqual({
      promptName: "review",
      values: { target_session: "s2" },
    });
  });
});

describe("PromptFormModal model input", () => {
  it("feeds the dropdown from the live catalog and preselects isDefault", () => {
    renderModelModal();

    const select = screen.getByLabelText(/Implementer model/) as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    // No pinned ids in the .prompty: the options are exactly the hydrated catalog.
    expect(Array.from(select.options).map((o) => o.value)).toEqual([
      "",
      ...TEST_MODELS.map((model) => model.id),
    ]);
    expect(select.value).toBe("basicChat");
    expect(screen.getByRole("button", { name: "Insert" })).toHaveProperty("disabled", false);
  });

  it("submits the selected model ids to the resolve API", async () => {
    let requestBody: unknown;
    server.use(
      http.post(
        "*/api/agent/code/sessions/current/prompts/resolve",
        async ({ request }) => {
          requestBody = await request.json();
          return HttpResponse.json({ text: "resolved" });
        },
      ),
    );
    const onInsert = vi.fn();

    renderModelModal({ onInsert });

    fireEvent.change(screen.getByLabelText(/Reviewer model/), {
      target: { value: "canSeeImages" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));

    await waitFor(() => expect(onInsert).toHaveBeenCalledWith("resolved"));
    expect(requestBody).toEqual({
      promptName: "implement-spec",
      values: { implementer: "basicChat", reviewer: "canSeeImages" },
    });
  });

  it("does not need a catalog provider for prompts without model inputs", () => {
    expect(() => renderModal()).not.toThrow();
  });
});
