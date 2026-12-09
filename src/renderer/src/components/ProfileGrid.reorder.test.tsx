import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act } from "@testing-library/react";
import type { Profile } from "../types/profile";
import type { SortableHandlers } from "../lib/sortable";

/**
 * The drag engine reports the order while the pointer is still down
 * (`onOrderChange`) and once more when it is released (`onCommit`). The grid
 * turns those into a CSS `order` preview and a single persisted reorder, which
 * is why it keeps a separate `liveOrder` instead of rewriting the profile
 * array mid-drag. The engine is stubbed so those two callbacks can be fired
 * directly; the real pointer handling is covered in sortable.test.ts.
 */

const engineMock = vi.hoisted(() => {
  const state: { handlers: SortableHandlers | null } = { handlers: null };
  const engine = {
    setOrder: vi.fn(),
    setEnabled: vi.fn(),
    setHandlers: vi.fn((handlers: SortableHandlers) => {
      state.handlers = handlers;
    }),
    attach: vi.fn(),
    dispose: vi.fn(),
    register: vi.fn(),
    pointerDown: vi.fn(),
    layoutChanged: vi.fn(),
    consumeSuppressedClick: vi.fn(() => false),
  };
  return { engine, state };
});

vi.mock("../lib/sortable", () => ({
  SortableEngine: function SortableEngine() {
    return engineMock.engine;
  },
}));

import ProfileGrid from "./ProfileGrid";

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

function renderGrid(onReorder: (names: string[]) => void) {
  render(
    <ProfileGrid
      profiles={[makeProfile("Alpha#EUW"), makeProfile("Beta#EUW")]}
      loading={false}
      onLaunch={vi.fn()}
      onDelete={vi.fn()}
      onReorder={onReorder}
    />,
  );
}

function orderOf(name: string): string {
  return (screen.getByRole("button", { name: `Reorder ${name}` }) as HTMLElement).style.order;
}

beforeEach(() => {
  engineMock.state.handlers = null;
});

describe("ProfileGrid drag preview", () => {
  it("applies the live order while dragging without persisting it", () => {
    const onReorder = vi.fn();
    renderGrid(onReorder);
    expect(orderOf("Alpha#EUW")).toBe("1");
    expect(orderOf("Beta#EUW")).toBe("2");

    act(() => engineMock.state.handlers!.onOrderChange(["Beta#EUW", "Alpha#EUW"]));

    expect(orderOf("Beta#EUW")).toBe("1");
    expect(orderOf("Alpha#EUW")).toBe("2");
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("persists the final order and drops the preview on commit", () => {
    const onReorder = vi.fn();
    renderGrid(onReorder);

    act(() => engineMock.state.handlers!.onCommit(["Beta#EUW", "Alpha#EUW"], true));
    expect(onReorder).toHaveBeenCalledWith(["Beta#EUW", "Alpha#EUW"]);
    expect(orderOf("Alpha#EUW")).toBe("1");
    expect(orderOf("Beta#EUW")).toBe("2");
  });

  it("does not persist a drag that ended where it started", () => {
    const onReorder = vi.fn();
    renderGrid(onReorder);

    act(() => engineMock.state.handlers!.onCommit(["Alpha#EUW", "Beta#EUW"], false));
    expect(onReorder).not.toHaveBeenCalled();
  });
});
