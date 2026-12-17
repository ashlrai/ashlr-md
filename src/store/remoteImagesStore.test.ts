/**
 * Remote images stay off (tracking-pixel guard) unless the setting is on or
 * the user loaded them for that one document this session.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { remoteImagesAllowed, useRemoteImagesStore } from "./remoteImagesStore";
import { useSettingsStore } from "./settingsStore";

describe("remoteImagesAllowed", () => {
  beforeEach(() => {
    useRemoteImagesStore.setState({ allowed: {} });
    useSettingsStore.setState({ loadRemoteImages: false });
  });

  it("is off by default for every document", () => {
    expect(remoteImagesAllowed("/a.md")).toBe(false);
    expect(remoteImagesAllowed(null)).toBe(false);
  });

  it("allowing one document does not allow another", () => {
    useRemoteImagesStore.getState().allow("/a.md");
    expect(remoteImagesAllowed("/a.md")).toBe(true);
    expect(remoteImagesAllowed("/b.md")).toBe(false);
  });

  it("treats an unsaved document (null path) as its own entry", () => {
    useRemoteImagesStore.getState().allow(null);
    expect(remoteImagesAllowed(null)).toBe(true);
    expect(remoteImagesAllowed("/a.md")).toBe(false);
  });

  it("the global setting allows every document", () => {
    useSettingsStore.setState({ loadRemoteImages: true });
    expect(remoteImagesAllowed("/anything.md")).toBe(true);
    expect(remoteImagesAllowed(null)).toBe(true);
  });

  it("keeps earlier allowances when another document is allowed", () => {
    const { allow } = useRemoteImagesStore.getState();
    allow("/a.md");
    allow("/b.md");
    expect(remoteImagesAllowed("/a.md")).toBe(true);
    expect(remoteImagesAllowed("/b.md")).toBe(true);
  });
});
