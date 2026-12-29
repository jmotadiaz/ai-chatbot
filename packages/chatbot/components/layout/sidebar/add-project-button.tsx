"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export const AddProjectButton: React.FC = () => {
  const router = useRouter();

  const handleAddProject = () => {
    const uuid = crypto.randomUUID();
    router.push(`/project/${uuid}/add`);
  };

  return (
    <Button
      variant="icon"
      size="icon"
      type="button"
      aria-label="Add project"
      title="Add project"
      className="size-7"
      onClick={handleAddProject}
    >
      <Plus className="size-4" />
    </Button>
  );
};
