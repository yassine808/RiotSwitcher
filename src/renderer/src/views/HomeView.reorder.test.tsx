import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, act } from "@testing-library/react";
import type { Profile } from "../types/profile";

/**
 * Reordering used to pass an inline arrow to the grid. The grid is memoized
 * now, so HomeView hands it a stable callback instead. These tests pin the
 * observable contract: the grid sees the new order immediately, the order is
 * persisted, and a failed persist reloads the saved order.
 */

const { callMock, gridProps } = vi.hoisted(() => ({
  callMock: vi.fn(),
  gridProps: { current: null as Record<string, unknown> | null },
}));

vi.mock("../hooks/useIPC", () => ({
  useIPC: () => ({ call: callMock, onEvent: () => () => undefined }),
}));

vi.mock("../components/ProfileGrid", () => ({
  default: (props: Record<string, unknown>) => {
    gridProps.current = props;
    return <div data-testid="grid" />;
  },
}));

import HomeView from "./HomeView";

function makeProfile(name: string): Profile {
  return {
    profile_name: name,
    description: "",
    valorant_puuid: "",
    valorant_region: "",
    valorant_in_game_name: name,
    valorant_data: {} as Profile["valorant_data"],
    is_running: false,
  };
}

const ALPHA = makeProfile("Alpha#EUW");
const BETA = makeProfile("Beta#EUW");

beforeEach(() => {
  gridProps.current = null;
  callMock.mockReset();
  callMock.mockImplementation(async (method: string) => {
    if (method === "get_profiles") return [ALPHA, BETA];
    if (method === "reorder_profiles") return { ok: true };
    return null;
  });
});

function gridNames(): string[] {
  return (gridProps.current!.profiles as Profile[]).map((profile) => profile.profile_name);
}

describe("HomeView profile reorder", () => {
  it("shows the new order immediately and persists it", async () => {
    render(<HomeView />);
    await waitFor(() => expect(gridProps.current?.profiles).toHaveLength(2));

    const onReorder = gridProps.current!.onReorder as (names: string[]) => void;
    act(() => onReorder(["Beta#EUW", "Alpha#EUW"]));

    expect(callMock).toHaveBeenCalledWith("reorder_profiles", { names: ["Beta#EUW", "Alpha#EUW"] });
    expect(gridNames()).toEqual(["Beta#EUW", "Alpha#EUW"]);
  });

  it("reloads the saved order when persisting fails", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    callMock.mockImplementation(async (method: string) => {
      if (method === "get_profiles") return [ALPHA, BETA];
      if (method === "reorder_profiles") throw new Error("backend down");
      return null;
    });

    render(<HomeView />);
    await waitFor(() => expect(gridProps.current?.profiles).toHaveLength(2));

    const loadsBefore = callMock.mock.calls.filter(([method]) => method === "get_profiles").length;
    const onReorder = gridProps.current!.onReorder as (names: string[]) => void;
    act(() => onReorder(["Beta#EUW", "Alpha#EUW"]));

    await waitFor(() =>
      expect(callMock.mock.calls.filter(([method]) => method === "get_profiles").length).toBeGreaterThan(loadsBefore),
    );
    expect(consoleError).toHaveBeenCalled();
    expect(gridNames()).toEqual(["Alpha#EUW", "Beta#EUW"]);
    consoleError.mockRestore();
  });
});
