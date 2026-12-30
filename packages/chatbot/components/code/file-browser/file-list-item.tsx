"use client";

import { useMemo } from "react";
import Link from "next/link";
import type { FC, ComponentProps  } from "react";
import { ChevronRight, Folder, MessageSquare } from "lucide-react";
import {
  Astro,
  Audio,
  BracketsBlue,
  CLang,
  CMake,
  CodeBlue,
  Cplus,
  Csharp,
  Csv,
  Dart,
  Database,
  Docker,
  Document,
  EditorConfig,
  Elixir,
  Erlang,
  Eslint,
  Graphql,
  Go,
  Haskell,
  Ignore,
  Image,
  Java,
  Js,
  Kotlin,
  License,
  Lock,
  Lua,
  MDX,
  Markdown,
  Next,
  Nix,
  PHP,
  PNPM,
  PDF,
  PostCSS,
  Prettier,
  Prisma,
  Python,
  Reactts,
  Ruby,
  Rust,
  Sass,
  Scala,
  Shell,
  Stylus,
  Svelte,
  SVG,
  Swift,
  Terraform,
  TypeScript as Typescript,
  Video,
  Vue,
  XML,
  Yaml,
  Zig,
  Zip,
  GoMod,
} from "@react-symbols/icons";
import type { GitChangeStatus } from "@/lib/features/code/file-browser/types";
import { CSS3Icon } from "@/components/ui/icons";
import { cn } from "@/lib/utils/helpers";

type IconComponent = FC<ComponentProps<"svg">>;

function fileExt(filename: string): string | null {
  const idx = filename.lastIndexOf(".");
  if (idx <= 0 || idx === filename.length - 1) return null;
  return filename.slice(idx + 1).toLowerCase();
}

const EXT_ICON_MAP: Record<string, IconComponent> = {
  js: Js,
  mjs: Js,
  cjs: Js,
  ts: Typescript,
  mts: Typescript,
  cts: Typescript,
  tsx: Reactts,
  jsx: Reactts,
  css: CSS3Icon,
  pcss: PostCSS,
  scss: Sass,
  sass: Sass,
  less: Stylus,
  styl: Stylus,
  html: CodeBlue,
  htm: CodeBlue,
  svg: SVG,
  md: Markdown,
  mdx: MDX,
  json: BracketsBlue,
  yml: Yaml,
  yaml: Yaml,
  xml: XML,
  toml: Document,
  ini: Document,
  cfg: Document,
  conf: Document,
  env: Document,
  py: Python,
  rb: Ruby,
  rs: Rust,
  go: Go,
  java: Java,
  kt: Kotlin,
  scala: Scala,
  dart: Dart,
  php: PHP,
  c: CLang,
  h: CLang,
  cpp: Cplus,
  cxx: Cplus,
  hpp: Cplus,
  cs: Csharp,
  swift: Swift,
  lua: Lua,
  zig: Zig,
  vue: Vue,
  svelte: Svelte,
  astro: Astro,
  elixir: Elixir,
  ex: Elixir,
  exs: Elixir,
  erl: Erlang,
  hs: Haskell,
  graphql: Graphql,
  gql: Graphql,
  prisma: Prisma,
  sql: Database,
  sh: Shell,
  bash: Shell,
  zsh: Shell,
  fish: Shell,
  dockerfile: Docker,
  dockerignore: Ignore,
  gitignore: Ignore,
  eslintrc: Eslint,
  eslint: Eslint,
  prettierrc: Prettier,
  prettier: Prettier,
  editorconfig: EditorConfig,
  license: License,
  lock: Lock,
  tf: Terraform,
  nix: Nix,
  cmake: CMake,
  svx: Svelte,
  png: Image,
  jpg: Image,
  jpeg: Image,
  gif: Image,
  webp: Image,
  ico: Image,
  bmp: Image,
  tiff: Image,
  mp4: Video,
  webm: Video,
  mov: Video,
  avi: Video,
  mkv: Video,
  mp3: Audio,
  wav: Audio,
  ogg: Audio,
  flac: Audio,
  aac: Audio,
  m4a: Audio,
  pdf: PDF,
  zip: Zip,
  tar: Zip,
  gz: Zip,
  rar: Zip,
  "7z": Zip,
  bz2: Zip,
  xz: Zip,
  csv: Csv,
  next: Next,
  nginx: Document,
  nunjucks: Document,
  twig: Document,
  liquid: Document,
  tex: Document,
};

function iconForFile(title: string, isDir: boolean): IconComponent | null {
  if (isDir) return null;
  const lowered = title.toLowerCase();

  if (lowered === "dockerfile") return Docker;
  if (lowered === "docker-compose.yml" || lowered === "docker-compose.yaml") return Docker;
  if (lowered === "makefile") return Document;
  if (lowered === "license" || lowered.startsWith("license")) return License;
  if (lowered === ".gitignore") return Ignore;
  if (lowered === ".editorconfig") return EditorConfig;
  if (lowered === ".env" || lowered.startsWith(".env.")) return Document;
  if (lowered === ".prettierrc" || lowered === "prettier.config.js") return Prettier;
  if (lowered === ".eslintrc" || lowered === ".eslintrc.js" || lowered === ".eslintrc.json") return Eslint;
  if (lowered === "pnpm-lock.yaml") return PNPM;
  if (lowered === "go.mod") return GoMod;
  if (lowered === "go.sum") return GoMod;

  const ext = fileExt(title);
  if (!ext) return null;
  return EXT_ICON_MAP[ext] ?? null;
}

const BADGE_STYLES: Record<GitChangeStatus, { label: string; className: string }> = {
  modified: { label: "modified", className: "text-amber-600 dark:text-amber-400" },
  added: { label: "added", className: "text-emerald-600 dark:text-emerald-400" },
  untracked: { label: "new", className: "text-emerald-600 dark:text-emerald-400" },
  renamed: { label: "renamed", className: "text-blue-600 dark:text-blue-400" },
  deleted: { label: "deleted", className: "text-red-600 dark:text-red-400" },
};

export interface FileListItemProps {
  title: string;
  subtitle?: string;
  isDir?: boolean;
  badge?: GitChangeStatus;
  commentCount?: number;
  /** Target File Browser URL. Ignored when `disabled` is set. */
  href: string;
  disabled?: boolean;
}

export const FileListItem: React.FC<FileListItemProps> = ({
  title,
  subtitle,
  isDir = false,
  badge,
  commentCount = 0,
  href,
  disabled = false,
}) => {
  const FileIcon = useMemo(() => iconForFile(title, isDir), [title, isDir]);
  const className = cn(
    "flex w-full min-h-10 items-center gap-3 px-3.5 py-1.5 text-left cursor-pointer",
    "hover:bg-secondary transition-colors",
    disabled &&
      "opacity-50 cursor-not-allowed hover:bg-transparent",
  );

  const content = (
    <>
      {isDir ? (
        <Folder size={18} className="shrink-0 text-sky-500" />
      ) : FileIcon ? (
        <FileIcon width={18} height={18} className="shrink-0" />
      ) : (
        <Document width={18} height={18} className="shrink-0" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{title}</span>
        {subtitle && (
          <span className="block truncate text-[13px] text-muted-foreground">
            {subtitle}
          </span>
        )}
      </span>
      {commentCount > 0 && (
        <span
          aria-label={`${commentCount} ${commentCount === 1 ? "comment thread or pending comment" : "comment threads or pending comments"}`}
          className="flex shrink-0 items-center gap-1 text-[13px] text-blue-700 dark:text-blue-300"
        >
          <MessageSquare size={14} aria-hidden="true" />
          {commentCount}
        </span>
      )}
      {badge && (
        <span
          className={cn(
            "shrink-0 text-[13px]",
            BADGE_STYLES[badge].className,
          )}
        >
          {BADGE_STYLES[badge].label}
        </span>
      )}
      {isDir && (
        <ChevronRight size={16} className="shrink-0 text-muted-foreground" />
      )}
    </>
  );

  return (
    <li>
      {disabled ? (
        <button type="button" disabled className={className}>
          {content}
        </button>
      ) : (
        <Link href={href} className={className}>
          {content}
        </Link>
      )}
    </li>
  );
};
