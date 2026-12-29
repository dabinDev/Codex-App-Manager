import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { managerApi } from "../../services/managerApi";
import { I18nProvider } from "../i18n";
import { navLocked } from "../navLock";
import { DesktopInstallation } from "./TraeInstallation";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function recover() {
  vi.useFakeTimers();
  const ended = vi.fn();
  const poll = vi.spyOn(managerApi, "getOperationSnapshot");
  const installed = vi.spyOn(managerApi, "traeCnInstalled").mockResolvedValue(true);
  vi.spyOn(managerApi, "getOperationCompletion").mockResolvedValue(null);
  const mount = () => render(
    <I18nProvider>
      <DesktopInstallation product="trae" recoveryId="install-1" onRecoveryEnded={ended} disabled={false} />
    </I18nProvider>,
  );
  return { ended, poll, installed, mount };
}

it("keeps the installer lock through one failed poll and returns recovery to Codex after completion", async () => {
  const { ended, poll, installed, mount } = recover();
  poll.mockRejectedValueOnce(new Error("temporary IPC error")).mockResolvedValue(null);
  const { container } = mount();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(navLocked()).toBe(true);
  expect(ended).not.toHaveBeenCalled();
  expect(installed).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(800));
  expect(ended).toHaveBeenCalledTimes(1);
  expect(navLocked()).toBe(false);
  expect(container.querySelector("section")).toHaveAttribute("data-status", "installed");
});

it("hands persistent snapshot failures back to shared recovery without claiming the product was installed", async () => {
  const { ended, poll, installed, mount } = recover();
  poll.mockRejectedValue(new Error("IPC unavailable"));
  const { container } = mount();
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(ended).toHaveBeenCalledTimes(1);
  expect(installed).not.toHaveBeenCalled();
  expect(navLocked()).toBe(false);
  expect(container.querySelector("section")).toHaveAttribute("data-status", "detectFailed");
});

it("stops polling a recovered installer when the product card unmounts", async () => {
  const { ended, poll, mount } = recover();
  poll.mockRejectedValue(new Error("temporary IPC error"));
  const { unmount } = mount();
  await act(() => vi.advanceTimersByTimeAsync(0));
  unmount();
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(poll).toHaveBeenCalledTimes(1);
  expect(ended).not.toHaveBeenCalled();
  expect(navLocked()).toBe(false);
});
