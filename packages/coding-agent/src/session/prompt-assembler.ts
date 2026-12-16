import { readFileSync } from "node:fs";
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";
import {
  extractUserContentParts,
  inlineAttachedFiles,
} from "../runtime/attached-files";

const LEADING_SKILL_COMMANDS =
  /^((?:\/skill:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:[ \t]+|(?=\r?\n|$)))+)([\s\S]*)$/;
const SKILL_NAME = /\/skill:([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)/g;

export interface PromptSkill {
  name: string;
  filePath: string;
  baseDir: string;
}

export type SkillFileReader = (path: string) => string;

export interface PiImage {
  type: "image";
  data: string;
  mimeType: string;
}

export interface PreparedPrompt {
  text: string;
  images: PiImage[];
  docCount: number;
  /** Original client text, stamped onto Pi's user message for later snapshots. */
  clientPromptText: string;
}

export interface PromptAssemblerOptions {
  skills: readonly PromptSkill[];
  readSkillFile?: SkillFileReader;
}

const defaultReadSkillFile: SkillFileReader = (path) => readFileSync(path, "utf8");

/**
 * Expands one or more leading `/skill:<name>` commands into `<skill>` blocks
 * preserving command order, stripping YAML frontmatter, and keeping any
 * trailing user text intact. Mid-prompt `/skill:` tokens are left untouched.
 */
export function expandLeadingSkillCommands(
  text: string,
  skills: readonly PromptSkill[],
  readSkillFile: SkillFileReader = defaultReadSkillFile,
): string {
  const match = text.match(LEADING_SKILL_COMMANDS);
  if (!match) return text;

  const names = Array.from(match[1]!.matchAll(SKILL_NAME), (command) => command[1]!);
  const blocks = names.map((name) => {
    const skill = skills.find((candidate) => candidate.name === name);
    if (!skill) {
      throw new Error(`Unknown skill: ${name}`);
    }
    const content = readSkillFile(skill.filePath);
    const body = stripFrontmatter(content).trim();
    return `<skill name="${skill.name}" location="${skill.filePath}">
References are relative to ${skill.baseDir}.

${body}
</skill>`;
  });
  const userText = match[2]!.replace(/^\s+/, "");
  return userText ? `${blocks.join("\n\n")}\n\n${userText}` : blocks.join("\n\n");
}

/**
 * Pure client-prompt assembly: extracts text/images/documents from AG-UI user
 * content, inlines attached text documents as fenced blocks, applies the
 * single-space fallback for image-only prompts, expands leading `/skill:`
 * commands, and preserves the original `clientPromptText` for transcript
 * snapshots.
 */
export function prepareClientPrompt(
  prompt: string,
  clientContent: unknown,
  options: PromptAssemblerOptions,
): PreparedPrompt {
  const readSkillFile = options.readSkillFile ?? defaultReadSkillFile;
  const extracted = extractUserContentParts(clientContent ?? prompt);
  const inlinedText = inlineAttachedFiles(extracted.text, extracted.docs);
  const unexpandedPromptText =
    inlinedText.length > 0 ? inlinedText : extracted.images.length > 0 ? " " : prompt;
  const text = expandLeadingSkillCommands(
    unexpandedPromptText,
    options.skills,
    readSkillFile,
  );
  const images = extracted.images.map((img): PiImage => ({
    type: "image",
    data: img.data,
    mimeType: img.mimeType,
  }));
  return {
    text,
    images,
    docCount: extracted.docs.length,
    clientPromptText: extracted.text,
  };
}

/**
 * Pure prompt assembler bound to a skill list and an injectable skill file
 * reader so prompt expansion can be tested without touching the filesystem.
 */
export class PromptAssembler {
  private readonly skills: readonly PromptSkill[];
  private readonly readSkillFile: SkillFileReader;

  constructor(options: PromptAssemblerOptions) {
    this.skills = options.skills;
    this.readSkillFile = options.readSkillFile ?? defaultReadSkillFile;
  }

  expandLeadingSkillCommands(text: string): string {
    return expandLeadingSkillCommands(text, this.skills, this.readSkillFile);
  }

  prepareClientPrompt(prompt: string, clientContent?: unknown): PreparedPrompt {
    return prepareClientPrompt(prompt, clientContent, {
      skills: this.skills,
      readSkillFile: this.readSkillFile,
    });
  }
}
