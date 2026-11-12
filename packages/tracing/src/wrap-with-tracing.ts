import { wrapLanguageModel } from "ai";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { createTracingMiddleware } from "./model-middleware";
import { getSharedTraceSink } from "./shared-sink";
import { isTracingEnabled } from "./types";

export const wrapWithTracing = (
  model: LanguageModelV4,
  runId: string,
): LanguageModelV4 => {
  if (!isTracingEnabled()) return model;
  const sink = getSharedTraceSink(runId);
  return wrapLanguageModel({
    model,
    middleware: createTracingMiddleware(sink),
  });
};
