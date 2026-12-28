import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { LocaleProvider, useI18n } from "../src/lib/i18n.js";

function Probe() {
  const { locale, setLocale, t } = useI18n();
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="projects">{t("projects")}</span>
      <button type="button" onClick={() => setLocale("ar")}>
        Switch to Arabic
      </button>
    </div>
  );
}

describe("i18n (EN/AR only, Step 7l)", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.lang = "en";
    document.documentElement.dir = "ltr";
  });

  it("defaults to English LTR and flips to Arabic RTL on switch", () => {
    render(
      <LocaleProvider>
        <Probe />
      </LocaleProvider>,
    );
    expect(screen.getByTestId("locale")).toHaveTextContent("en");
    expect(screen.getByTestId("projects")).toHaveTextContent("Projects");
    expect(document.documentElement.dir).toBe("ltr");

    fireEvent.click(screen.getByRole("button", { name: /Switch to Arabic/ }));
    expect(screen.getByTestId("locale")).toHaveTextContent("ar");
    expect(screen.getByTestId("projects")).toHaveTextContent("المشاريع");
    expect(document.documentElement.lang).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");
    expect(localStorage.getItem("dp-locale")).toBe("ar");
  });
});
