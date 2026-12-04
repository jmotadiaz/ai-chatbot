/* eslint-disable @typescript-eslint/no-explicit-any */
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const authState = vi.hoisted(() => ({ session: { user: { id: "user-1" } } as any }));

vi.mock("@/lib/features/auth/cached-auth", () => ({
  getSession: vi.fn(async () => authState.session),
}));

const state = vi.hoisted(() => ({
  artifactsDir: "",
  enabled: true,
}));

vi.mock("config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("config")>();
  return {
    ...actual,
    config: {
      codingAgentEnabled: () => state.enabled,
      codingAgentArtifactsDir: () => state.artifactsDir,
    },
  };
});

import { GET } from "@/app/(chat)/api/agent/code/[project]/artifacts/[artifact]/route";

/**
 * The route resolves its segments from Next's route context (params are the
 * decoded dynamic segments); the request URL is no longer parsed by hand.
 */
function artifactCall(project: string, artifact: string): [Request, { params: Promise<{ project: string; artifact: string }> }] {
  return [
    new Request(`http://test/api/agent/code/${project}/artifacts/${artifact}`),
    { params: Promise.resolve({ project, artifact }) },
  ];
}


let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "artifacts-"));
  state.artifactsDir = root;
  state.enabled = true;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("GET /api/agent/code/[project]/artifacts/[artifact]", () => {
  it("returns 401 when unauthenticated", async () => {
    const prev = authState.session;
    authState.session = null as any;
    const res = await GET(...artifactCall("p", "a"));
    expect(res.status).toBe(401);
    authState.session = prev;
  });

  it("returns 404 when coding agent disabled", async () => {
    state.enabled = false;
    const res = await GET(...artifactCall("p", "a"));
    expect(res.status).toBe(404);
  });

  it("returns 404 for unsafe segments", async () => {
    const res = await GET(...artifactCall("..", "a"));
    expect(res.status).toBe(404);
  });

  it("returns 404 for percent-encoded traversal in the artifact segment", async () => {
    const res = await GET(...artifactCall("p", "../secret"));
    expect(res.status).toBe(404);
  });

  it("returns 404 for dot / dotfile / parent segments", async () => {
    for (const seg of [".", "..", ".hidden"]) {
      const res = await GET(...artifactCall("p", seg));
      expect(res.status).toBe(404);
    }
  });

  it("returns 404 when artifact resolves outside the artifacts root via symlink", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "outside-"));
    try {
      await mkdir(path.join(outside, "evil"), { recursive: true });
      await writeFile(path.join(outside, "evil", "index.html"), "<html>evil</html>");
      const linkPath = path.join(root, "p", "escape");
      await mkdir(path.join(root, "p"), { recursive: true });
      try {
        await symlink(path.join(outside, "evil"), linkPath);
      } catch {
        // Platform cannot create symlinks; skip gracefully.
        return;
      }
      const res = await GET(...artifactCall("p", "escape"));
      expect(res.status).toBe(404);
    } finally {
      await rm(outside, { recursive: true, force: true });
      await rm(path.join(root, "p", "escape"), { recursive: true, force: true });
    }
  });

  it("returns 404 when artifact file does not exist", async () => {
    const res = await GET(...artifactCall("p", "a"));
    expect(res.status).toBe(404);
  });

  it("returns 200 with correct headers for existing artifact", async () => {
    const dir = path.join(root, "p", "a");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "index.html"), "<html><body>hi</body></html>");

    const res = await GET(...artifactCall("p", "a"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toContain("https://cdn.tailwindcss.com");
    expect(csp).toContain("https://cdn.jsdelivr.net");
    expect(csp).toContain("https://unpkg.com");
    expect(csp).toContain("default-src 'none'");
    const body = await res.text();
    expect(body).toContain("hi");
  });
});
