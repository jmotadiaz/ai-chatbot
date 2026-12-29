import { Locator } from "@playwright/test";

/**
 * Component Object Model for Header functionality
 * Encapsulates header interactions and elements
 */
export class HeaderComponent {
  readonly container: Locator;
  readonly sidebarToggleButton: Locator;

  constructor(container: Locator) {
    this.container = container;

    // The toggle is rendered as a div with an aria-label; use a locator that targets the attribute
    this.sidebarToggleButton = container.locator('[aria-label="Toggle sidebar"]').first();
  }

  async toggleSidebar() {
    await this.sidebarToggleButton.click();
  }
}
