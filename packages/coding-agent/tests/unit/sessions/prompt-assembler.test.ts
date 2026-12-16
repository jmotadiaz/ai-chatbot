import { describe, expect, it, vi } from "vitest";
import {
  PromptAssembler,
  expandLeadingSkillCommands,
  prepareClientPrompt,
  type PromptSkill,
} from "../../../src/session/prompt-assembler";

const SKILLS: PromptSkill[] = [
  {
    name: "alpha",
    filePath: "/virtual/skills/alpha/SKILL.md",
    baseDir: "/virtual/skills/alpha",
  },
  {
    name: "code-review",
    filePath: "/virtual/skills/code-review/SKILL.md",
    baseDir: "/virtual/skills/code-review",
  },
];

const SKILL_FILES: Record<string, string> = {
  "/virtual/skills/alpha/SKILL.md": [
    "---",
    "name: alpha",
    "description: Alpha skill",
    "---",
    "",
    "Follow alpha steps.",
    "",
  ].join("\n"),
  "/virtual/skills/code-review/SKILL.md": [
    "---",
    "name: code-review",
    "description: Review code",
    "---",
    "Check standards and spec.",
  ].join("\n"),
};

function makeInMemoryReader() {
  return vi.fn((filePath: string) => {
    const content = SKILL_FILES[filePath];
    if (content === undefined) {
      throw new Error(`Unexpected skill path: ${filePath}`);
    }
    return content;
  });
}

describe("PromptAssembler (pure, no disk I/O)", () => {
  it("passes plain text prompts through untouched without reading skill files", () => {
    const readSkillFile = makeInMemoryReader();
    const assembler = new PromptAssembler({ skills: SKILLS, readSkillFile });

    const prepared = assembler.prepareClientPrompt("Explain how the event log works");

    expect(readSkillFile).not.toHaveBeenCalled();
    expect(prepared).toEqual({
      text: "Explain how the event log works",
      images: [],
      docCount: 0,
      clientPromptText: "Explain how the event log works",
    });
  });

  it("expands a single leading /skill: command, strips frontmatter, and preserves clientPromptText", () => {
    const readSkillFile = makeInMemoryReader();
    const assembler = new PromptAssembler({ skills: SKILLS, readSkillFile });

    const raw = "/skill:alpha Please inspect src/index.ts";
    const prepared = assembler.prepareClientPrompt(raw, raw);

    expect(readSkillFile).toHaveBeenCalledTimes(1);
    expect(readSkillFile).toHaveBeenCalledWith("/virtual/skills/alpha/SKILL.md");
    expect(prepared.text).toBe(
      [
        '<skill name="alpha" location="/virtual/skills/alpha/SKILL.md">',
        "References are relative to /virtual/skills/alpha.",
        "",
        "Follow alpha steps.",
        "</skill>",
        "",
        "Please inspect src/index.ts",
      ].join("\n"),
    );
    expect(prepared.clientPromptText).toBe(raw);
    expect(prepared.images).toEqual([]);
    expect(prepared.docCount).toBe(0);
  });

  it("expands multiple leading /skill: commands in order with and without trailing user text", () => {
    const readSkillFile = makeInMemoryReader();
    const assembler = new PromptAssembler({ skills: SKILLS, readSkillFile });

    const withTail = assembler.prepareClientPrompt(
      "/skill:code-review /skill:alpha\n\nApply both carefully",
    );
    expect(withTail.text).toBe(
      [
        '<skill name="code-review" location="/virtual/skills/code-review/SKILL.md">',
        "References are relative to /virtual/skills/code-review.",
        "",
        "Check standards and spec.",
        "</skill>",
        "",
        '<skill name="alpha" location="/virtual/skills/alpha/SKILL.md">',
        "References are relative to /virtual/skills/alpha.",
        "",
        "Follow alpha steps.",
        "</skill>",
        "",
        "Apply both carefully",
      ].join("\n"),
    );
    expect(withTail.clientPromptText).toBe(
      "/skill:code-review /skill:alpha\n\nApply both carefully",
    );

    const skillOnly = assembler.expandLeadingSkillCommands("/skill:alpha /skill:code-review");
    expect(skillOnly).toBe(
      [
        '<skill name="alpha" location="/virtual/skills/alpha/SKILL.md">',
        "References are relative to /virtual/skills/alpha.",
        "",
        "Follow alpha steps.",
        "</skill>",
        "",
        '<skill name="code-review" location="/virtual/skills/code-review/SKILL.md">',
        "References are relative to /virtual/skills/code-review.",
        "",
        "Check standards and spec.",
        "</skill>",
      ].join("\n"),
    );
  });

  it("leaves mid-prompt /skill: tokens unexpanded", () => {
    const readSkillFile = makeInMemoryReader();
    const assembler = new PromptAssembler({ skills: SKILLS, readSkillFile });

    const prompt = "Do not invoke /skill:alpha mid sentence";
    expect(assembler.expandLeadingSkillCommands(prompt)).toBe(prompt);
    expect(readSkillFile).not.toHaveBeenCalled();
  });

  it("throws Unknown skill when a leading /skill: command does not match available skills", () => {
    const readSkillFile = makeInMemoryReader();
    const assembler = new PromptAssembler({ skills: SKILLS, readSkillFile });

    expect(() => assembler.prepareClientPrompt("/skill:missing do work")).toThrow(
      "Unknown skill: missing",
    );
    expect(readSkillFile).not.toHaveBeenCalled();

    expect(() =>
      assembler.expandLeadingSkillCommands("/skill:alpha /skill:ghost"),
    ).toThrow("Unknown skill: ghost");
  });

  it("inlines attached documents, extracts images, expands leading skills, and preserves clientPromptText", () => {
    const readSkillFile = makeInMemoryReader();
    const assembler = new PromptAssembler({ skills: SKILLS, readSkillFile });

    const docPayload = Buffer.from("# Spec\nline 2", "utf8").toString("base64");
    const clientContent = [
      { type: "text", text: "/skill:alpha Review this file and screenshot" },
      {
        type: "document",
        source: { type: "data", value: docPayload, mimeType: "text/markdown" },
        metadata: { filename: "spec.md" },
      },
      {
        type: "image",
        source: {
          type: "data",
          value: "data:image/png;base64,iVBORw0KGgo=",
          mimeType: "image/png",
        },
      },
      {
        type: "image",
        source: {
          type: "data",
          value: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
          mimeType: "image/gif",
        },
      },
    ];

    const prepared = assembler.prepareClientPrompt("fallback", clientContent);

    expect(prepared.docCount).toBe(1);
    expect(prepared.clientPromptText).toBe("/skill:alpha Review this file and screenshot");
    expect(prepared.images).toEqual([
      { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
      {
        type: "image",
        data: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        mimeType: "image/gif",
      },
    ]);
    expect(prepared.text).toBe(
      [
        '<skill name="alpha" location="/virtual/skills/alpha/SKILL.md">',
        "References are relative to /virtual/skills/alpha.",
        "",
        "Follow alpha steps.",
        "</skill>",
        "",
        "Review this file and screenshot",
        "",
        '<<<ATTACHED_FILE filename="spec.md" mimeType="text/markdown">>>',
        "# Spec",
        "line 2",
        "<<<END_ATTACHED_FILE>>>",
      ].join("\n"),
    );
  });

  it('uses a single-space (" ") fallback for image-only prompts while keeping clientPromptText empty', () => {
    const readSkillFile = makeInMemoryReader();
    const assembler = new PromptAssembler({ skills: SKILLS, readSkillFile });

    const prepared = assembler.prepareClientPrompt("", [
      {
        type: "image",
        source: { type: "data", value: "aW1hZ2U=", mimeType: "image/jpeg" },
      },
    ]);

    expect(readSkillFile).not.toHaveBeenCalled();
    expect(prepared).toEqual({
      text: " ",
      images: [{ type: "image", data: "aW1hZ2U=", mimeType: "image/jpeg" }],
      docCount: 0,
      clientPromptText: "",
    });
  });

  it("falls back to the raw prompt when clientContent has no text, docs, or images", () => {
    const readSkillFile = makeInMemoryReader();

    const prepared = prepareClientPrompt("raw prompt fallback", [], {
      skills: SKILLS,
      readSkillFile,
    });

    expect(prepared).toEqual({
      text: "raw prompt fallback",
      images: [],
      docCount: 0,
      clientPromptText: "",
    });
  });

  it("supports standalone expandLeadingSkillCommands without instantiating PromptAssembler", () => {
    const readSkillFile = makeInMemoryReader();

    const result = expandLeadingSkillCommands(
      "/skill:code-review check diff",
      SKILLS,
      readSkillFile,
    );

    expect(result).toContain('<skill name="code-review"');
    expect(result).toContain("Check standards and spec.");
    expect(result.endsWith("\n\ncheck diff")).toBe(true);
  });
});
