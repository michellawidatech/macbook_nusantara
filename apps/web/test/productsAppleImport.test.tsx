/**
 * The import screen says where each row's variants came from (2026-12-05):
 * "Apple specs ✓" with a link to Apple's page, or "No specs — fill in" for a
 * model Apple's data does not cover.
 */
import { App as AntdApp } from "antd";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProductsPage } from "../src/routes/products/ProductsPage.js";

vi.setConfig({ testTimeout: 90_000 });

const originalMatchMedia = window.matchMedia;
afterEach(() => {
  vi.unstubAllGlobals();
  window.matchMedia = originalMatchMedia;
});

/** A wide screen: the import table's checkboxes only exist there. */
function useDesktopViewport() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => {
      const min = /min-width:\s*(\d+)px/.exec(query);
      return {
        matches: min !== null && Number(min[1]) <= 1200,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      } as MediaQueryList;
    },
  });
}

describe("AppleDB import screen", () => {
  it("tags Apple-verified rows with their page, and rows with no specs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              {
                name: "iPad mini (6th generation) Wi-Fi",
                identifier: ["iPad14,1"],
                type: "iPad mini",
                soc: "A15",
                released: "2021-09-24",
                key: "iPad14,1",
              },
              {
                name: "MacBook Pro (Imaginary, 2031)",
                identifier: ["Mac98,1"],
                type: "MacBook Pro",
                released: "2031-01-01",
                key: "Mac98,1",
              },
            ]),
          ),
      ),
    );
    useDesktopViewport();
    const user = userEvent.setup();
    render(
      <AntdApp>
        <MemoryRouter>
          <ProductsPage />
        </MemoryRouter>
      </AntdApp>,
    );
    await user.click(
      (await screen.findAllByText("Import from AppleDB"))[0]!.closest(
        "button",
      )!,
    );
    expect(await screen.findByText("iPad mini (6th generation)")).toBeTruthy();
    expect(screen.getByText("Apple specs ✓")).toBeTruthy();
    expect(
      screen.getByText("Apple page").closest("a")!.getAttribute("href"),
    ).toMatch(/^https:\/\/support\.apple\.com\//);
    expect(screen.getByText("No specs — fill in")).toBeTruthy();
    expect(screen.getByText("Storage: 64GB, 256GB")).toBeTruthy();
    // A row with nothing to build variants from cannot be ticked.
    const ghost = screen
      .getByText("MacBook Pro (Imaginary, 2031)")
      .closest("tr")!;
    expect(
      (ghost.querySelector("input[type=checkbox]") as HTMLInputElement)
        .disabled,
    ).toBe(true);
  });
});
