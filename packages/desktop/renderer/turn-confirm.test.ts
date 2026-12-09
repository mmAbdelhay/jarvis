// @vitest-environment jsdom
import type { Turn } from "@jarvis/core";
import { describe, expect, it, vi } from "vitest";
import { confirmButton } from "./turn-confirm.js";

const turn = (over: Partial<Turn> = {}): Turn => ({
  role: "assistant",
  text: "Grant @gaber agent access to acme? Say yes to confirm.",
  language: "en",
  at: 1,
  ...over,
});

describe("confirmButton", () => {
  it("confirms the turn's pending action once, and a newer turn retires it", () => {
    const confirm = vi.fn(async () => undefined);
    expect(confirmButton(turn(), confirm)).toBeUndefined();
    const first = confirmButton(turn({ confirm: "confirm-1" }), confirm) as HTMLButtonElement;
    expect(first.textContent).toBe("Confirm");
    first.click();
    first.click();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith("confirm-1", "en");
    const second = confirmButton(
      turn({ confirm: "confirm-2", language: "ar" }),
      confirm,
    ) as HTMLButtonElement;
    expect(second.textContent).toBe("تأكيد");
    confirmButton(turn({ role: "user", text: "hm" }), confirm);
    expect(second.disabled).toBe(true);
    second.click();
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});
