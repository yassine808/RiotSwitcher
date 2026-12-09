import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import PlayerCardPicker from "./PlayerCardPicker";

/**
 * The picker has two card sources: the remote catalogue from the Python
 * backend and the animated APNGs listed by the Electron main process. These
 * tests pin the category switch, so a broken source cannot silently hide the
 * other one, and that selecting a card sends its URL to the backend.
 */

const call = vi.fn();
const getAnimatedCards = vi.fn();

vi.mock("../hooks/useIPC", () => ({
  useIPC: () => ({ call, onEvent: vi.fn() }),
}));

beforeEach(() => {
  call.mockReset();
  getAnimatedCards.mockReset();
  window.electronAPI = { getAnimatedCards } as unknown as Window["electronAPI"];

  call.mockImplementation(async (method: string) => {
    if (method === "get_playercards") {
      return [{ uuid: "u1", displayName: "Jett Card", largeArt: "https://example.test/jett.png" }];
    }
    return { ok: true };
  });
  getAnimatedCards.mockResolvedValue([{ name: "Astra", url: "card://animated/Astra_Mastery_Card_animated.apng" }]);
});

function renderPicker() {
  return render(<PlayerCardPicker profileName="Alpha#EUW" currentCardUrl="" onClose={vi.fn()} onApplied={vi.fn()} />);
}

describe("PlayerCardPicker categories", () => {
  it("shows animated cards by default and normal cards on the second tab", async () => {
    renderPicker();

    expect(await screen.findByText("Astra")).toBeDefined();
    expect(screen.queryByText("Jett Card")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Normal/ }));

    expect(await screen.findByText("Jett Card")).toBeDefined();
    expect(screen.queryByText("Astra")).toBeNull();
  });

  it("lists the animated tab before the normal one", async () => {
    renderPicker();

    const tabs = await screen.findAllByRole("button", { name: /^(Animated|Normal)/ });
    expect(tabs.map((tab) => tab.textContent?.match(/^(Animated|Normal)/)?.[0])).toEqual(["Animated", "Normal"]);
  });

  it("counts both sources independently", async () => {
    renderPicker();

    await waitFor(() => expect(screen.getByRole("button", { name: /^Normal/ })).toBeDefined());
    expect(screen.getByRole("button", { name: /^Animated/ })).toBeDefined();
  });

  it("uses the same tall tile for animated and normal cards", async () => {
    renderPicker();

    const animatedTile = (await screen.findByText("Astra")).closest("button");
    expect(animatedTile?.className).toContain("aspect-[67/160]");

    fireEvent.click(screen.getByRole("button", { name: /^Normal/ }));

    const normalTile = (await screen.findByText("Jett Card")).closest("button");
    expect(normalTile?.className).toContain("aspect-[67/160]");
  });

  it("shows charging skeleton tiles while the catalogue loads", () => {
    call.mockImplementation(() => new Promise(() => {}));
    renderPicker();

    const loadingGrid = screen.getByLabelText("Loading cards");
    expect(loadingGrid.querySelectorAll(".picker-card-skeleton")).toHaveLength(8);
  });

  it("keeps the skeleton over a card image until it has loaded", async () => {
    renderPicker();

    const tile = (await screen.findByText("Astra")).closest("button");
    expect(tile?.querySelector(".picker-card-skeleton")).not.toBeNull();

    fireEvent.load(tile?.querySelector("img") as HTMLImageElement);
    await waitFor(() => expect(tile?.querySelector(".picker-card-skeleton")).toBeNull());
  });

  it("sends the animated card URL to set_playercard", async () => {
    renderPicker();
    fireEvent.click(await screen.findByText("Astra"));

    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("set_playercard", {
        name: "Alpha#EUW",
        card_url: "card://animated/Astra_Mastery_Card_animated.apng",
      }),
    );
  });

  it("shows the empty state when no animated card is installed", async () => {
    getAnimatedCards.mockResolvedValue([]);
    renderPicker();

    expect(await screen.findByText("No animated cards found")).toBeDefined();
  });

  it("scales a tile on hover and restores it on leave", async () => {
    renderPicker();

    const tile = (await screen.findByText("Astra")).closest("button") as HTMLButtonElement;
    fireEvent.mouseEnter(tile);
    expect(tile.style.transform).toBe("scale(1.04)");

    fireEvent.mouseLeave(tile);
    expect(tile.style.transform).toBe("scale(1)");
  });

  it("treats an image error as loaded so the skeleton is removed", async () => {
    renderPicker();

    const tile = (await screen.findByText("Astra")).closest("button") as HTMLButtonElement;
    expect(tile.querySelector(".picker-card-skeleton")).not.toBeNull();

    fireEvent.error(tile.querySelector("img") as HTMLImageElement);
    await waitFor(() => expect(tile.querySelector(".picker-card-skeleton")).toBeNull());
  });

  it("returns the shortcut button to idle two seconds after success", async () => {
    const createProfileShortcut = vi.fn(async () => ({ path: "C:\\Users\\Yassine\\Desktop\\Alpha.lnk" }));
    window.electronAPI = { getAnimatedCards, createProfileShortcut } as unknown as Window["electronAPI"];

    renderPicker();
    const button = await screen.findByRole("button", { name: /desktop shortcut/i });

    vi.useFakeTimers();
    try {
      fireEvent.click(button);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(screen.getByText("Shortcut ready")).toBeDefined();

      act(() => {
        vi.advanceTimersByTime(2000);
      });

      expect(screen.getByText("Desktop shortcut")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
