import "server-only";

import { registerTelemetry } from "ai";
import { OpenTelemetry } from "@ai-sdk/otel";

/**
 * Registers the AI SDK's OpenTelemetry integration.
 *
 * AI SDK 7 moved span collection out of the `ai` package: telemetry is on by
 * default once an integration is registered, and off when nothing is
 * registered (`telemetry: { isEnabled: false }` opts out per call). The app
 * registers it from `instrumentation.ts`, next to `registerOTel`, so the spans
 * land in the same tracer provider as the rest of the application.
 */
export const registerAiSdkTelemetry = (): void => {
  registerTelemetry(new OpenTelemetry());
};
