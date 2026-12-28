import { z } from "zod";
import { auth } from "@/lib/features/auth/auth-config";
import { refinePrompt } from "@/lib/features/meta-prompt/actions";

const refinePromptMessagePartSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  filename: z.string().optional(),
  mediaType: z.string().optional(),
});

const refinePromptTextFileSchema = z.object({
  filename: z.string().optional(),
  mediaType: z.string().optional(),
  content: z.string().optional(),
});

const refinePromptMessageSchema = z.object({
  role: z.string(),
  parts: z.array(refinePromptMessagePartSchema).optional(),
  metadata: z
    .object({
      textFiles: z.array(refinePromptTextFileSchema).optional(),
    })
    .optional(),
});

const refinePromptBodySchema = z.object({
  message: refinePromptMessageSchema,
  messages: z.array(refinePromptMessageSchema).optional(),
  mode: z.enum(["chat", "coding-agent", "system-prompt"]).optional(),
  projectId: z.string().min(1).optional(),
  projectTitle: z.string().optional(),
  contextHint: z.string().optional(),
});

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user) {
    return new Response("Unauthorized", { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = refinePromptBodySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid request body", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const { message, messages, mode, projectId, projectTitle, contextHint } =
    parsed.data;
  const input = (message.parts ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");

  if (!input.trim()) {
    return Response.json(
      { error: "Prompt text is required" },
      { status: 400 },
    );
  }

  const text = await refinePrompt({
    input,
    messages,
    draftMessage: message,
    mode,
    projectId,
    projectTitle,
    contextHint,
    userId: session.user.id,
  });

  return Response.json({ text });
}
