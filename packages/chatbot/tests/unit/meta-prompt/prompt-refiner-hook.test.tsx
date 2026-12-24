/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { usePromptRefiner } from "@/lib/features/meta-prompt/hooks/use-prompt-refiner";

const toastError = vi.hoisted(() => vi.fn());

vi.mock("sonner", () => ({
  toast: { error: toastError },
}));

/**
 * Prompt Refiner client state (ticket 08, replaces the `refine.spec` E2E).
 * The browser E2E routed `/api/refine-prompt` with page.route; here the same
 * contract is intercepted at fetch, and the server side is covered by
 * `tests/unit/meta-prompt/refine-prompt-route.test.ts` through the Gateway.
 */
describe("usePromptRefiner", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ text: "refined text" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    toastError.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function setup(initial: { input: string; status?: "ready" | "submitted" }) {
    const setInput = vi.fn();
    const hook = renderHook(
      (props: { input: string; status?: "ready" | "submitted" }) =>
        usePromptRefiner({
          input: props.input,
          setInput,
          messages: [],
          mode: "chat",
          status: props.status ?? "ready",
        }),
      { initialProps: initial },
    );
    return { ...hook, setInput };
  }

  it("posts the input to /api/refine-prompt and replaces it with the refined text", async () => {
    const { result, setInput } = setup({ input: "hello world" });

    act(() => result.current.refinePrompt());

    await waitFor(() => expect(setInput).toHaveBeenCalledWith("refined text"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/refine-prompt");
    const body = JSON.parse(String(init.body));
    expect(body.message.parts[0]).toEqual({ type: "text", text: "hello world" });
    expect(body.mode).toBe("chat");
    expect(result.current.hasPreviousMessage).toBe(true);
  });

  it("undo restores the original input and hides itself", async () => {
    const { result, setInput, rerender } = setup({ input: "hello world" });

    act(() => result.current.refinePrompt());
    await waitFor(() => expect(result.current.hasPreviousMessage).toBe(true));

    rerender({ input: "refined text" });
    act(() => result.current.undo());

    expect(setInput).toHaveBeenLastCalledWith("hello world");
    expect(result.current.hasPreviousMessage).toBe(false);
  });

  it("forgets the previous message once the conversation is submitted", async () => {
    const { result, rerender } = setup({ input: "hello world" });

    act(() => result.current.refinePrompt());
    await waitFor(() => expect(result.current.hasPreviousMessage).toBe(true));

    rerender({ input: "refined text", status: "submitted" });
    await waitFor(() => expect(result.current.hasPreviousMessage).toBe(false));
  });

  it("does nothing when the input is empty or whitespace", () => {
    for (const input of ["", "   \n\t  "]) {
      const { result } = setup({ input });

      act(() => result.current.refinePrompt());

      expect(fetchMock).not.toHaveBeenCalled();
      expect(result.current.hasPreviousMessage).toBe(false);
      cleanup();
    }
  });

  it("discards a late response when the user edited the input while loading", async () => {
    let resolveJson!: (value: { text: string }) => void;
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      json: () =>
        new Promise<{ text: string }>((resolve) => {
          resolveJson = resolve;
        }),
    }));
    const { result, setInput, rerender } = setup({ input: "hello world" });

    act(() => result.current.refinePrompt());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    rerender({ input: "edited while loading" });

    await act(async () => {
      resolveJson({ text: "refined text" });
    });
    await waitFor(() =>
      expect(result.current.isLoadingRefinedPrompt).toBe(false),
    );

    expect(setInput).not.toHaveBeenCalled();
    expect(result.current.hasPreviousMessage).toBe(false);
  });

  it("discards a late response after the message was sent", async () => {
    let resolveJson!: (value: { text: string }) => void;
    fetchMock.mockImplementationOnce(async () => ({
      ok: true,
      json: () =>
        new Promise<{ text: string }>((resolve) => {
          resolveJson = resolve;
        }),
    }));
    const { result, setInput, rerender } = setup({ input: "hello world" });

    act(() => result.current.refinePrompt());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    rerender({ input: "", status: "submitted" });

    await act(async () => {
      resolveJson({ text: "refined text" });
    });
    await waitFor(() =>
      expect(result.current.isLoadingRefinedPrompt).toBe(false),
    );

    expect(setInput).not.toHaveBeenCalled();
    expect(result.current.hasPreviousMessage).toBe(false);
  });

  it("restores isLoading and reports a JSON parse error", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new Error("bad json");
      },
    });
    const { result, setInput } = setup({ input: "hello world" });

    act(() => result.current.refinePrompt());

    await waitFor(() =>
      expect(result.current.isLoadingRefinedPrompt).toBe(false),
    );
    expect(toastError).toHaveBeenCalledWith(
      expect.stringContaining("Error generating text"),
    );
    expect(setInput).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
