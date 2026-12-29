import { fireEvent, screen } from "@testing-library/react";

/**
 * Opens the composer's message options on the skills list. The menu goes
 * straight there when it has nothing else to offer, so the row is clicked only
 * when there is a first level. Popups open via `startTransition`: async queries
 * wait for the flush.
 */
export async function openSkillsMenu(): Promise<void> {
  fireEvent.click(screen.getByLabelText("Message options"));
  const row = (await screen.findByText("Skills and prompts")).closest("button");
  if (row) fireEvent.click(row);
  await screen.findByRole("tab", { name: "Skills" });
}
