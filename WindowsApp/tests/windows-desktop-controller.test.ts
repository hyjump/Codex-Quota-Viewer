import { describe, expect, test } from "vitest";

import { parseTasklistCsv } from "@main/services/windows-desktop-controller";

describe("parseTasklistCsv", () => {
  test("parses running tasklist rows", () => {
    const output = `"Codex.exe","12000","Console","1","120,432 K"`;
    expect(parseTasklistCsv(output)).toEqual([
      {
        imageName: "Codex.exe",
        pid: 12000,
      },
    ]);
  });

  test("returns empty array when no process is running", () => {
    expect(parseTasklistCsv("INFO: No tasks are running which match the specified criteria.")).toEqual([]);
  });
});
