export interface OfficialRepairSummary {
  createdThreads: number;
  updatedThreads: number;
  updatedSessionIndexEntries: number;
  removedBrokenThreads: number;
  hiddenSnapshotOnlySessions: number;
}

export class ThreadRepairClient {
  constructor(private readonly baseUrl: string) {}

  async rescanAndRepair() {
    await this.post("/api/sessions/rescan");
    const response = await this.post("/api/codex/repair");
    return (response as { stats?: OfficialRepairSummary }).stats ?? {
      createdThreads: 0,
      updatedThreads: 0,
      updatedSessionIndexEntries: 0,
      removedBrokenThreads: 0,
      hiddenSnapshotOnlySessions: 0,
    };
  }

  private async post(pathname: string) {
    const response = await fetch(`${this.baseUrl}${pathname}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: "{}",
    });

    if (!response.ok) {
      const message = (await response.text()).trim();
      throw new Error(message || `HTTP ${response.status}`);
    }

    return response.json();
  }
}
