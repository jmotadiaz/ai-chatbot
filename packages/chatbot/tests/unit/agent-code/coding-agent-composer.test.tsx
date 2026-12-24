/** @vitest-environment jsdom */
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  CodingAgentComposer,
  type CodingAgentComposerAttachments,
  type CodingAgentComposerCapabilities,
  type CodingAgentComposerDraft,
  type CodingAgentComposerRefiner,
  type CodingAgentComposerSubmit,
} from "@/components/code/coding-agent-composer";

const capabilities: CodingAgentComposerCapabilities = {
  skills: [
    { name: "code-review", description: "Review code changes" },
    { name: "find-docs", description: "Find current documentation" },
  ],
  isLoadingSkills: false,
  skillsError: null,
  prompts: [
    {
      name: "summarize",
      description: "Summarize a document",
      inputs: [
        {
          name: "length",
          kind: "string",
          description: "Length",
          required: false,
          default: "short",
        },
      ],
    },
  ],
  sessions: [],
  isLoadingPrompts: false,
  promptsError: null,
};

interface HarnessProps {
  initialInput?: string;
  initialSkills?: string[];
  capabilities?: CodingAgentComposerCapabilities;
  refiner?: Partial<CodingAgentComposerRefiner>;
  submit?: Partial<CodingAgentComposerSubmit>;
  draft?: Partial<Omit<CodingAgentComposerDraft, "input" | "setInput" | "selectedSkills" | "setSelectedSkills">>;
  attachments?: CodingAgentComposerAttachments;
  leadingControls?: ReactNode;
  secondaryAction?: ReactNode;
}

const Harness: React.FC<HarnessProps> = ({
  initialInput = "",
  initialSkills = [],
  capabilities: capabilitiesProp = capabilities,
  refiner,
  submit,
  draft,
  attachments,
  leadingControls,
  secondaryAction,
}) => {
  const [input, setInput] = useState(initialInput);
  const [selectedSkills, setSelectedSkills] = useState(initialSkills);
  return (
    <CodingAgentComposer
      sessionId="s"
      capabilities={capabilitiesProp}
      draft={{
        input,
        setInput,
        selectedSkills,
        setSelectedSkills,
        ...draft,
      }}
      refiner={{
        isLoading: false,
        hasPreviousMessage: false,
        onRefine: vi.fn(),
        onUndo: vi.fn(),
        ...refiner,
      }}
      submit={{
        onSubmit: vi.fn(),
        isLoading: false,
        ...submit,
      }}
      attachments={attachments}
      leadingControls={leadingControls}
      secondaryAction={secondaryAction}
    />
  );
};

beforeEach(() => {
  vi.stubGlobal("CSS", { supports: () => true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CodingAgentComposer", () => {
  it("renders leading skill chips and toggles them through the controlled setter", async () => {
    render(
      <Harness initialSkills={["find-docs"]} />,
    );

    expect(screen.getByLabelText("Selected skills").textContent).toContain(
      "find-docs",
    );
    expect(
      screen.getByLabelText("Remove find-docs skill"),
    ).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Select skills"));
    const option = await screen.findByRole("button", { name: /code-review/ });
    fireEvent.click(option);

    expect(screen.getByLabelText("Remove code-review skill")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Remove find-docs skill"));
    expect(screen.queryByLabelText("Remove find-docs skill")).toBeNull();
    expect(screen.getByLabelText("Remove code-review skill")).toBeTruthy();
  });

  it("disables Refine while the draft is empty and wires Refine and Undo", () => {
    const onRefine = vi.fn();
    const onUndo = vi.fn();
    render(
      <Harness
        refiner={{ hasPreviousMessage: true, onRefine, onUndo }}
      />,
    );

    const refine = screen.getByLabelText("Refine prompt") as HTMLButtonElement;
    expect(refine.disabled).toBe(true);
    expect(screen.getByLabelText("Undo refined prompt")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Undo refined prompt"));
    expect(onUndo).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "Improve this prompt" },
    });
    expect(refine.disabled).toBe(false);
    fireEvent.click(refine);
    expect(onRefine).toHaveBeenCalledTimes(1);
  });

  it("blocks submit for an empty draft, while loading, or when disabled", () => {
    const onSubmit = vi.fn((event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
    });
    const onCancel = vi.fn();
    const { rerender } = render(
      <Harness submit={{ onSubmit, onCancel }} />,
    );

    const send = () => screen.getByLabelText("Send message") as HTMLButtonElement;
    expect(send().disabled).toBe(true);

    fireEvent.change(screen.getByTestId("chat-input"), {
      target: { value: "Ship it" },
    });
    expect(send().disabled).toBe(false);
    fireEvent.click(send());
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(
      <Harness
        initialInput="Ship it"
        submit={{ onSubmit, isLoading: true, onCancel }}
      />,
    );
    // Loading renders the spinner button, clickable as cancel when provided.
    const loadingSend = send();
    expect(loadingSend.getAttribute("type")).toBe("button");
    fireEvent.click(loadingSend);
    expect(onCancel).toHaveBeenCalledTimes(1);

    rerender(
      <Harness
        initialInput="Ship it"
        submit={{ onSubmit, disabled: true }}
      />,
    );
    expect(send().disabled).toBe(true);
  });

  it("locks Refine, Undo and the textarea when the draft is disabled", () => {
    render(
      <Harness
        initialInput="Locked draft"
        initialSkills={["code-review"]}
        draft={{ disabled: true, skillsDisabled: true }}
        refiner={{ hasPreviousMessage: true }}
      />,
    );

    expect((screen.getByTestId("chat-input") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByLabelText("Refine prompt") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Undo refined prompt") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByLabelText("Remove code-review skill")).toBeNull();
    expect((screen.getByLabelText("Select skills") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Send message") as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens the prompt form modal from the skills picker and inserts the resolved text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ text: "resolved text" }),
      })),
    );
    render(<Harness />);

    fireEvent.click(screen.getByLabelText("Select skills"));
    fireEvent.click(await screen.findByRole("tab", { name: "Prompts" }));
    fireEvent.click(await screen.findByText("summarize"));

    await waitFor(() => {
      expect(screen.getByText("summarize", { selector: "h2" })).toBeTruthy();
    });

    // Cancel keeps the dropdown open for another pick.
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("summarize", { selector: "h2" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Prompts" })).toBeTruthy();

    fireEvent.click(screen.getByText("summarize"));
    await screen.findByText("summarize", { selector: "h2" });
    fireEvent.click(screen.getByRole("button", { name: "Insert" }));

    await waitFor(() => {
      expect(
        (screen.getByTestId("chat-input") as HTMLTextAreaElement).value,
      ).toBe("resolved text");
    });
    await waitFor(() => {
      expect(screen.queryByRole("tab", { name: "Prompts" })).toBeNull();
    });
  });
});
