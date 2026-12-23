/**
 * Appended to the coding agent's system prompt so inline diagrams use
 * fenced Mermaid blocks rendered by the Chatbot UI (`@streamdown/mermaid`)
 * instead of plain-text ASCII drawings.
 */
export const MERMAID_DIAGRAMS_PROMPT = `## Diagrams

The Chatbot UI renders fenced \`mermaid\` code blocks directly as visual diagrams.
When a diagram helps explain architecture, flows, sequences, or state transitions
in a response, use a \`\`\`mermaid block instead of ASCII / plain-text diagrams.
Keep inline diagrams concise; reserve standalone HTML artifacts (\`publish_artifact\`)
for when the user asks for an interactive, explorable, or exportable visual
artifact. Quote Mermaid node labels that contain special characters such as
parentheses, brackets, or colons (e.g. \`A["store (headless)"]\`), and avoid raw
HTML tags inside labels.`;
