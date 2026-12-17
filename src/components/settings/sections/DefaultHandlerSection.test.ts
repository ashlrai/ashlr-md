import { describe, expect, it } from "vitest";
import { unknownHandlerMessage } from "./DefaultHandlerSection";

describe("DefaultHandlerSection unknownHandlerMessage", () => {
  it("explains why detection failed and gives a concrete next step for each reason", () => {
    expect(unknownHandlerMessage("dev-unbundled")).toMatch(
      /dev mode.*Open system settings/i,
    );
    expect(unknownHandlerMessage("helper-missing")).toMatch(
      /mdopener-setdefault.*Reinstall Ashlr MD/i,
    );
    expect(unknownHandlerMessage("helper-exec-failed")).toMatch(
      /mdopener-setdefault.*Reinstall Ashlr MD/i,
    );
    expect(unknownHandlerMessage("xdg-missing")).toMatch(
      /xdg-mime.*sudo apt install xdg-utils/i,
    );
    expect(unknownHandlerMessage("xdg-query-failed")).toMatch(
      /xdg-mime default 'Ashlr MD\.desktop' text\/markdown/,
    );
    expect(unknownHandlerMessage("ipc-error")).toMatch(
      /Open system settings.*Ashlr MD/i,
    );
  });
});
