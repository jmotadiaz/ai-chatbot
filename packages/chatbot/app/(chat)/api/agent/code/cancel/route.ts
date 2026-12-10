import { handleQueuePost } from "@/lib/features/code/bridge";
import { withAuth } from "@/lib/features/auth/with-auth/handler";

/**
 * Cancel the active turn. The worker clears the queues it armed with the
 * cancelled run; the chip is driven by the worker's queue-update event
 * arriving over the already-open run stream, not by this response.
 */
export const POST = withAuth((user, req) =>
  handleQueuePost(req, user.id, "cancel"),
);
