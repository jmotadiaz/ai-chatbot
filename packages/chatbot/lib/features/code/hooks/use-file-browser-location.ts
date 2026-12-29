"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import {
  parseFileBrowserLocation,
  type FileBrowserLocation,
} from "@/lib/features/code/file-browser/file-links";

/** The File Browser's current location: the URL is its only source of truth. */
export function useFileBrowserLocation(
  initialLocation?: FileBrowserLocation,
): FileBrowserLocation {
  const searchParams = useSearchParams();
  return useMemo(() => {
    // The RSC-parsed location is only a consistent SSR fallback while
    // `useSearchParams()` has no entries; once params arrive both renders use
    // the same parser and cannot diverge.
    if (Array.from(searchParams.keys()).length === 0 && initialLocation) {
      return initialLocation;
    }
    return parseFileBrowserLocation(searchParams);
  }, [initialLocation, searchParams]);
}
