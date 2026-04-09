import { describe, expect, test } from "vitest";

import {
  displayNameScore,
  resolveAccountSummaryDisplayName,
} from "@main/services/account-display-name";

describe("account display names", () => {
  test("prefers the official email over generic placeholder names", () => {
    expect(
      resolveAccountSummaryDisplayName(
        "ChatGPT Account",
        "person@example.com",
      ),
    ).toBe("person@example.com");
  });

  test("preserves explicit user-renamed account names", () => {
    expect(
      resolveAccountSummaryDisplayName(
        "Work Account",
        "person@example.com",
      ),
    ).toBe("Work Account");
  });

  test("scores custom names above generic placeholders", () => {
    expect(displayNameScore("Work Account", "manualChatGPT")).toBeGreaterThan(
      displayNameScore("ChatGPT Account", "manualChatGPT"),
    );
  });
});
