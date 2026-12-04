import type { User } from "next-auth";
import type { UserType } from "@/lib/features/auth/auth-config";
import { getSession } from "@/lib/features/auth/cached-auth";

/**
 * A route's dynamic segments, decoded by Next and delivered as a record.
 * Routes without dynamic segments resolve to an empty record.
 */
export type RouteParams = Record<string, string>;

/**
 * Next 16 App Router route context: `params` is a Promise the handler awaits.
 */
export interface RouteContext<P extends RouteParams = RouteParams> {
  params: Promise<P>;
}

type Handler<P extends RouteParams> = (
  request: Request,
  context?: RouteContext<P>,
) => Promise<Response>;

type AuthenticatedHandler<P extends RouteParams> = (
  user: {
    id: string;
    type: UserType;
  } & User,
  request: Request,
  context: RouteContext<P>,
) => Promise<Response>;

/**
 * Wrap a route handler with cookie authentication and hand it the route
 * context Next passed in. Dynamic routes declare their segments through `P`
 * and await `context.params` — no route hand-parses `url.pathname` any more.
 */
export function withAuth<P extends RouteParams = RouteParams>(
  handler: AuthenticatedHandler<P>,
): Handler<P> {
  return async (request, context) => {
    const session = await getSession();
    if (!session?.user) {
      return new Response("Unauthorized", { status: 401 });
    }

    // Next always passes a route context; direct callers (unit tests) may omit
    // it. An empty params record keeps such calls typed and harmless — a
    // dynamic handler would resolve no segments and fail its own lookup.
    return handler(
      session.user,
      request,
      context ?? { params: Promise.resolve({} as P) },
    );
  };
}
