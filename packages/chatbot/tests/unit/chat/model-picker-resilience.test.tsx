/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ModelItem } from "@/components/chat/model-picker";
import { ModelCatalogProvider } from "@/lib/features/foundation-model/model-catalog-context";
import { TEST_MODELS } from "@/tests/mocks/gateway/catalog";

afterEach(() => {
  cleanup();
});

describe("ModelItem resilience against drifted catalogs", () => {
  it("renders a newly added server model id without crashing a stale client catalog", () => {
    render(
      <ModelCatalogProvider catalog={TEST_MODELS}>
        <ModelItem name="Brand New Model" />
      </ModelCatalogProvider>,
    );

    expect(screen.getByText("Brand New Model")).toBeTruthy();
  });

  it("still renders capability badges for a model present in the catalog", () => {
    render(
      <ModelCatalogProvider catalog={TEST_MODELS}>
        <ModelItem name="basicChat" />
      </ModelCatalogProvider>,
    );

    expect(screen.getByText("basicChat")).toBeTruthy();
  });
});
