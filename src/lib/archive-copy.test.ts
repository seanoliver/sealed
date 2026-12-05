import { describe, expect, it } from "vitest";
import { archiveDoneText, archiveFailedText, contactsLabel, PAGE_OUT_OF_DATE } from "./archive-copy";

describe("archive copy", () => {
  it("counts contacts in the singular and plural", () => {
    expect(contactsLabel(1)).toBe("1 contact");
    expect(contactsLabel(4)).toBe("4 contacts");
  });

  it("explains a failed archive with the network hint by default", () => {
    expect(archiveFailedText({ verb: "archive", label: "4 contacts" })).toBe(
      "Couldn't archive 4 contacts. Check your connection and try again.",
    );
  });

  it("passes another reason through", () => {
    expect(archiveFailedText({ verb: "restore", label: "Walter Brandt", reason: PAGE_OUT_OF_DATE })).toBe(
      "Couldn't restore Walter Brandt. This page is out of date. Reload, then try again.",
    );
  });

  it("says how many went through before a later batch failed", () => {
    expect(archiveFailedText({ verb: "archive", label: "1 contact", done: 1000 })).toBe(
      "Couldn't archive 1 contact. Check your connection and try again. 1000 contacts were archived before that.",
    );
  });

  it("confirms what was done", () => {
    expect(archiveDoneText({ verb: "archive", label: "Walter Brandt" })).toBe("Archived Walter Brandt.");
    expect(archiveDoneText({ verb: "restore", label: "2 contacts" })).toBe("Restored 2 contacts.");
  });
});
