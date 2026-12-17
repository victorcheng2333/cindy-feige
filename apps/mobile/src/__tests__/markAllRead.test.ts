import { describe, expect, it } from "vitest";

import { isMarkAllReadCandidate, runWithConcurrency, selectMarkAllReadItems } from "@/session/markAllRead";

type Item = Parameters<typeof isMarkAllReadCandidate>[0];

function item(id: string, patch: Partial<Item> = {}, deviceLinkDeviceId = "mac-1"): Item {
  return {
    session: { id, deviceLinkDeviceId } as Item["session"],
    pendingInteractionCount: 0,
    scheduleInfo: null,
    liveActivity: undefined,
    ...patch,
  };
}

describe("mark all read targets", () => {
  it("includes finished and failed tasks that still show a dot", () => {
    expect(isMarkAllReadCandidate(item("done", { liveActivity: { attention: true } as Item["liveActivity"] }))).toBe(true);
    expect(isMarkAllReadCandidate(item("run", { scheduleInfo: { unreadCount: 2 } as Item["scheduleInfo"] }))).toBe(true);
  });

  it("skips tasks without a dot and tasks still waiting for the user", () => {
    expect(isMarkAllReadCandidate(item("quiet"))).toBe(false);
    expect(isMarkAllReadCandidate(item("waiting", {
      pendingInteractionCount: 1,
      liveActivity: { attention: true } as Item["liveActivity"],
    }))).toBe(false);
  });

  it("keeps one row per task on each computer", () => {
    const unread = { liveActivity: { attention: true } as Item["liveActivity"] };
    const picked = selectMarkAllReadItems([
      item("a", unread),
      item("a", unread),
      item("a", unread, "mac-2"),
      item("b"),
    ]);
    expect(picked.map((row) => `${(row.session as { deviceLinkDeviceId: string }).deviceLinkDeviceId}:${row.session.id}`))
      .toEqual(["mac-1:a", "mac-2:a"]);
  });

  it("looks inside merged automation rows instead of only the primary run", () => {
    const unread = { liveActivity: { attention: true } as Item["liveActivity"] };
    const runs = [
      item("run-waiting", { pendingInteractionCount: 1 }),
      item("run-done", unread),
      item("run-unread-schedule", { scheduleInfo: { unreadCount: 1 } as Item["scheduleInfo"] }),
      item("run-failed", { scheduleInfo: { unreadCount: 0, hasUnreadFailedRun: true } as Item["scheduleInfo"] }),
      item("run-running", { liveActivity: { attention: true, phase: "running" } as Item["liveActivity"] }),
      item("run-quiet"),
    ];
    const grouped = { ...runs[0], pendingInteractionCount: 1, automationGroup: { items: runs } };
    expect(selectMarkAllReadItems([grouped]).map((row) => row.session.id))
      .toEqual(["run-done", "run-unread-schedule", "run-failed"]);
  });

  it("never runs more than the concurrency limit at once and visits every item", async () => {
    let active = 0;
    let peak = 0;
    const visited: number[] = [];
    await runWithConcurrency(Array.from({ length: 10 }, (_, index) => index), 4, async (value) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      visited.push(value);
      active -= 1;
    });
    expect(peak).toBe(4);
    expect([...visited].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});
