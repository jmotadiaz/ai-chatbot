"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Breadcrumbs } from "./breadcrumbs";
import { useFileBrowserLocation } from "@/lib/features/code/hooks/use-file-browser-location";
import {
  breadcrumbsForLocation,
  dirViewHref,
  dirname,
  fileBrowserLocationHref,
  type FileBrowserLocation,
} from "@/lib/features/code/file-browser/file-links";
import { HeaderTitle } from "@/components/layout/header/header-title";
import { buttonVariants } from "@/components/ui/button";

export interface FileBrowserHeaderProps {
  project: string;
  sessionId: string;
  initialLocation?: FileBrowserLocation;
}

/**
 * Says where you are and goes one step back: from a file to the list that
 * holds it, from the lists to the chat.
 */
export const FileBrowserHeader: React.FC<FileBrowserHeaderProps> = ({
  project,
  sessionId,
  initialLocation,
}) => {
  const location = useFileBrowserLocation(initialLocation);
  const { file, scope } = location;
  const name = file?.split("/").pop();

  const back = !file
    ? { href: `/agent/code/${project}/${sessionId}`, label: "Back to chat" }
    : {
        label: "Close file",
        href:
          scope === "tree"
            ? dirViewHref(project, sessionId, dirname(file))
            : fileBrowserLocationHref(project, sessionId, {
                scope: "uncommitted",
                dir: "",
                file: null,
              }),
      };

  return (
    <>
      <Link
        href={back.href}
        aria-label={back.label}
        title={back.label}
        className={buttonVariants({ variant: "icon", size: "icon" })}
      >
        <ArrowLeft />
      </Link>
      {name && scope === "tree" ? (
        <Breadcrumbs
          crumbs={breadcrumbsForLocation(project, sessionId, location)}
          activeFileName={name}
        />
      ) : (
        <HeaderTitle context={project}>{name ?? "Files"}</HeaderTitle>
      )}
    </>
  );
};
