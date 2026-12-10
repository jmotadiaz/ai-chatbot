import "server-only";
import { config } from "config";
import { WorkerClient } from "coding-agent/client";

/**
 * The one construction of the worker client. `baseUrl` is the configured
 * worker URL; every other field is per-call state, so callers that need
 * several RPCs either share one client or open their own — both are the same
 * door, and no route or action builds a `WorkerClient` itself.
 */
export function openWorkerClient(): WorkerClient {
  return new WorkerClient(config.codingAgentWorkerUrl());
}
