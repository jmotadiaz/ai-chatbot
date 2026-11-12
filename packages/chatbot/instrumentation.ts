import { registerOTel } from '@vercel/otel'
import { config } from "config";
import { registerAiSdkTelemetry } from "@/lib/infrastructure/ai/telemetry";

export function register() {
  // Avoid noisy/unstable tracing output during local development.
  // Enable explicitly with OTEL_ENABLED=1, or rely on production defaults.
  const isEnabled = config.otelEnabled() || config.environment() === "prod"
  if (!isEnabled) return

  registerOTel({
    serviceName: 'next-app',
    instrumentations: [
      {
        name: 'ai-instrumentation',
        include: [/^\/api\/ai/]
      }
    ]
  })

  // AI SDK 7: registering the integration is what turns telemetry on (it is
  // opt-out per call, no longer opted in with `isEnabled: true`). It runs
  // after `registerOTel` so the integration picks up the real tracer provider.
  registerAiSdkTelemetry()
}
