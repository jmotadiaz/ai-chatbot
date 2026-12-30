import { notFound } from "next/navigation";
import { config } from "config";
import { FileBrowserPage } from "@/components/code/file-browser-page";
import {
  withAuth,
  type Authenticated,
} from "@/lib/features/auth/with-auth/hoc";
import {
  loadCodingAgentSessionCapabilities,
  loadCodingAgentSnapshot,
} from "@/lib/features/code/bridge";
import { Sidebar } from "@/components/layout/sidebar/sidebar";
import { ClientErrorWrapper } from "@/components/code/client-error-wrapper";
import { parseFileBrowserLocation } from "@/lib/features/code/file-browser/file-links";

async function CodingAgentFilesPage({
  params,
  searchParams,
  user,
}: {
  params: Promise<{ project: string; sessionId: string }>;
  searchParams: Promise<{
    scope?: string | string[];
    dir?: string | string[];
    file?: string | string[];
  }>;
} & Authenticated) {
  if (!config.codingAgentEnabled()) return notFound();
  const { project, sessionId } = await params;
  const initialLocation = parseFileBrowserLocation(await searchParams);
  // The session's metadata profile travels with the page (same bridge readers
  // the chat page's render uses), so the Markdown-to-session modal never
  // re-asks for skills or prompts. A worker that is down degrades to nulls —
  // the modal then surfaces the same "could not be loaded" errors the old
  // per-datum hooks did — and the page itself never fails for it.
  const [capabilitiesProfile, snapshotResult] = await Promise.all([
    loadCodingAgentSessionCapabilities({ userId: user.id!, sessionId }),
    // Comment Threads come from the same Worker snapshot as the chat render.
    // A Worker that is down degrades cleanly to no threads: the page keeps
    // working exactly as before.
    loadCodingAgentSnapshot({ userId: user.id!, sessionId }).catch(() => null),
  ]);
  const snapshot = snapshotResult?.ok ? snapshotResult.snapshot : null;
  const initialCommentThreads = snapshot?.commentThreads ?? [];
  const initialRunning = snapshot?.running ?? false;
  const initialActiveTurnThreadIds = snapshot?.activeTurnThreadIds ?? [];
  return (
    <>
      <Sidebar user={user} />
      <ClientErrorWrapper sessionId={sessionId}>
        <FileBrowserPage
          project={project}
          sessionId={sessionId}
          initialLocation={initialLocation}
          capabilitiesProfile={capabilitiesProfile}
          initialCommentThreads={initialCommentThreads}
          initialRunning={initialRunning}
          initialActiveTurnThreadIds={initialActiveTurnThreadIds}
        />
      </ClientErrorWrapper>
    </>
  );
}

export default withAuth(CodingAgentFilesPage);
