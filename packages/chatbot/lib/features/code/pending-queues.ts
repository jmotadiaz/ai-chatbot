"use client";

import type { BaseEvent } from "@ag-ui/client";
import { isQueueUpdateCustom, type AguiEvent } from "coding-agent/agui/event";
import {
  emptyPendingQueues,
  pendingQueuesOf,
  stringArrayOf,
  type PendingQueues,
} from "coding-agent/protocol";

/**
 * Shared pending-queue helpers for the steering-mid-turn flow (chatbot
 * side). The queue-update event and the snapshot are the sources of truth for
 * the raw queues, and every surface (chip, steering bubble) derives its own
 * text from that one value.
 *
 * The wire shape and its coercion helpers are the worker's own, imported from
 * `coding-agent/protocol` (ADR 0016): this module is no longer a hand-kept
 * mirror of the worker's `pending-queues.ts`, only the client-side predicates
 * built on top of the shared value.
 */

export type { PendingQueues };
export { emptyPendingQueues, pendingQueuesOf, stringArrayOf };

/**
 * The first non-blank entry of a single raw queue, or null when that queue
 * holds nothing visible. Each surface derives its own text from its own
 * queue (chip from `followUp`, transcript bubble from `steering`), so the
 * dispatch rule stays exclusive without a second source of truth. Callers
 * hold typed `PendingQueues`; malformed payloads are coerced by
 * `pendingQueuesOf` before they get here.
 */
export function firstQueueText(queue: readonly string[]): string | null {
  return queue.find((entry) => entry.trim().length > 0) ?? null;
}

/**
 * The single armed message across both worker queues: the follow-up entry
 * first, the steering entry otherwise. Used where the worker drained the
 * queues and the text must come back to the caller (abort returns it as an
 * editable draft); the surfaces themselves read their own queue through
 * `firstQueueText`. First non-blank wins; null when nothing is armed,
 * including malformed input.
 */
export function pendingChipText(
  pending: { steering?: unknown; followUp?: unknown } | null | undefined,
): string | null {
  if (!pending || typeof pending !== "object") return null;
  return (
    firstQueueText(stringArrayOf(pending.followUp)) ??
    firstQueueText(stringArrayOf(pending.steering))
  );
}

/**
 * The raw queues from a queue-update CUSTOM event, stored verbatim so every
 * surface derives from the same value. Non-queue events (and malformed
 * values) return undefined so the caller leaves its state untouched; empty
 * queues come back as empty queues, which clears whatever was armed (e.g.
 * after delivery).
 */
export function pendingQueuesFromEvent(event: BaseEvent): PendingQueues | undefined {
  const aguiEvent = event as unknown as AguiEvent;
  if (!isQueueUpdateCustom(aguiEvent)) return undefined;
  const value = aguiEvent.value;
  if (!value || typeof value !== "object") return undefined;
  return pendingQueuesOf(value);
}

export interface MidTurnSelection {
  skillCount: number;
  commentCount: number;
  fileCount: number;
}

/**
 * Client-side guard for mid-turn sends (US8): skills, file comments and
 * file attachments never travel with queue operations (plain text v1), and
 * the composer disables those sources while a turn runs — but a selection
 * armed before the run started survives. Returns the precise visible error
 * when anything non-text is still selected so the caller can surface it
 * with the draft preserved and WITHOUT calling the worker (which would
 * reject late). Text-level commands (`/skill:…`, `/…`) stay in the text and
 * are rejected worker-side with its own precise message, now propagated
 * verbatim by the queue routes instead of wrapped in a generic status.
 */
export function midTurnBlockReason(selection: MidTurnSelection): string | null {
  if (selection.skillCount > 0) {
    return "Skills cannot be queued while a turn is running (plain text only)";
  }
  if (selection.commentCount > 0) {
    return "Comments cannot be queued while a turn is running. Wait for the turn to end to send them.";
  }
  if (selection.fileCount > 0) {
    return "Attachments cannot be queued while a turn is running (plain text only)";
  }
  return null;
}
