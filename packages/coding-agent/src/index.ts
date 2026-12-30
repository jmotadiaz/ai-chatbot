import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { CommentInput } from "./protocol";

export type { AgentSessionEvent };

export interface RelaxedTextContent {
  type?: string;
  text?: string;
}

export interface RelaxedThinkingContent {
  type?: string;
  thinking?: string;
  redacted?: boolean;
}

export interface RelaxedToolCall {
  type?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
}

export interface RelaxedImageContent {
  type?: string;
  data?: string;
  mimeType?: string;
}

export type ContentBlock = RelaxedTextContent | RelaxedThinkingContent | RelaxedToolCall | RelaxedImageContent;

export interface CodingAgentMessage {
  id?: string;
  /** Worker-minted immutable primary key stamped by the message-identity extension / DB gate. */
  messageId?: string;
  /** Legacy pre-ADR-0019 client message id preserved for historical JSONL compatibility. */
  clientMessageId?: string;
  /** Original client prompt text before skill/attachment expansion. */
  clientPromptText?: string;
  /** Normalized comment inputs attached to the initial user message of a Turn. */
  commentInputs?: CommentInput[];
  role?: string;
  toolCallId?: string;
  content?: string | ContentBlock[];
  stopReason?: string;
  errorMessage?: string;
  /** Creation timestamp assigned by Pi when the message object is constructed. */
  timestamp?: number;
}

type RelaxedDeep<T> = T extends Array<infer U>
  ? Array<RelaxedDeep<U>>
  : T extends object
    ? T extends { type: infer Type }
      ? { type?: Type } & { [K in Exclude<keyof T, "type">]?: RelaxedProperty<K, T[K]> } & { [key: string]: unknown }
      : { [K in keyof T]?: RelaxedProperty<K, T[K]> } & { [key: string]: unknown }
    : T;

type RelaxedProperty<K, V> = K extends "content"
  ? string | ContentBlock[]
  : K extends "toolCall"
    ? RelaxedToolCall
    : K extends "message"
      ? CodingAgentMessage
      : K extends "result"
        ? unknown
        : RelaxedDeep<V>;

type RelaxedAssistantMessageEvent<T> = T extends unknown
  ? { type: T extends { type: infer Type } ? Type : never } & {
      [K in Exclude<keyof T, "type">]?: RelaxedProperty<K, T[K]>;
    } & {
      toolCall?: RelaxedToolCall;
    } & { [key: string]: unknown }
  : never;

export type CodingAgentEvent = {
  [T in AgentSessionEvent as T["type"]]: { type: T["type"] } & {
    [K in Exclude<keyof T, "type">]?: K extends "assistantMessageEvent"
      ? RelaxedAssistantMessageEvent<T[K]>
      : RelaxedProperty<K, T[K]>
  } & { [key: string]: unknown }
}[AgentSessionEvent["type"]] | { type: "error"; message: string };

export type CodingAgentAssistantEvent = Extract<
  CodingAgentEvent,
  { type: "message_update" }
>["assistantMessageEvent"];
