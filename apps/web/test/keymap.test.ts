import { describe, expect, it } from "vitest";
import {
  isSystemChord,
  isTypingTarget,
  logicalKey,
  targetHandlesKey,
  type KeyLike,
} from "@/lib/keymap";

/* ============================================================
 * The shortcut matrix, typed on two keyboards.
 *
 * `code` is the physical key and never changes. `key` is what the
 * active layout prints: on ЙЦУКЕН the D key sends "в", so a keymap
 * reading `key` goes dead the moment the input language changes.
 *
 * Cyrillic characters below are the ones macOS and Windows emit
 * for those physical keys on a Russian layout.
 * ============================================================ */
const KEYS: { action: string; code: string; en: string; ru: string }[] = [
  { action: "done", code: "KeyD", en: "d", ru: "в" },
  { action: "wait", code: "KeyW", en: "w", ru: "ц" },
  { action: "notifications", code: "KeyS", en: "s", ru: "ы" },
  { action: "irrelevant", code: "KeyX", en: "x", ru: "ч" },
  { action: "open source", code: "KeyO", en: "o", ru: "щ" },
  { action: "theme", code: "KeyT", en: "t", ru: "е" },
  { action: "undo", code: "KeyZ", en: "z", ru: "я" },
  { action: "full details", code: "KeyF", en: "f", ru: "а" },
  { action: "next", code: "KeyJ", en: "j", ru: "о" },
  { action: "prev", code: "KeyK", en: "k", ru: "л" },
];

/** The logical keys Stage's keymap compares against. Keeping the list here
 * makes a new binding that forgets layout independence fail loudly. */
const BOUND = new Set([
  "d", "w", "s", "x", "o", "t", "z", "f", "j", "k",
  "1", "2", " ", "Enter", "Escape",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
]);

const ev = (over: Partial<KeyLike> & { key: string }): KeyLike => over;

describe("logicalKey — same shortcut on any layout", () => {
  it("Shift+/ is ? on both layouts, plain / is not", () => {
    expect(logicalKey(ev({ key: "?", code: "Slash", shiftKey: true }))).toBe("?");
    expect(logicalKey(ev({ key: ",", code: "Slash", shiftKey: true }))).toBe("?");
    expect(logicalKey(ev({ key: "/", code: "Slash" }))).toBe("/");
  });
  for (const { action, code, en, ru } of KEYS) {
    it(`${action}: ${code} means "${en}" typing English and typing Russian ("${ru}")`, () => {
      expect(logicalKey(ev({ key: en, code }))).toBe(en);
      expect(logicalKey(ev({ key: ru, code }))).toBe(en);
    });
  }

  it("every physical key in the matrix lands on a bound shortcut", () => {
    for (const { code, ru } of KEYS) {
      expect(BOUND.has(logicalKey(ev({ key: ru, code })))).toBe(true);
    }
  });

  it("uppercase (Caps Lock or Shift) still means the shortcut", () => {
    expect(logicalKey(ev({ key: "D", code: "KeyD" }))).toBe("d");
    expect(logicalKey(ev({ key: "В", code: "KeyD" }))).toBe("d");
  });

  it("reads digits from the number row and the numpad alike", () => {
    expect(logicalKey(ev({ key: "1", code: "Digit1" }))).toBe("1");
    expect(logicalKey(ev({ key: "2", code: "Digit2" }))).toBe("2");
    expect(logicalKey(ev({ key: "1", code: "Numpad1" }))).toBe("1");
    // a Russian layout leaves the number row alone, so this is belt and braces
    expect(logicalKey(ev({ key: "!", code: "Digit1" }))).toBe("1");
  });

  it("passes named keys through — they carry no character on any layout", () => {
    expect(logicalKey(ev({ key: "Enter", code: "Enter" }))).toBe("Enter");
    expect(logicalKey(ev({ key: "Enter", code: "NumpadEnter" }))).toBe("Enter");
    expect(logicalKey(ev({ key: "Escape", code: "Escape" }))).toBe("Escape");
    expect(logicalKey(ev({ key: "ArrowDown", code: "ArrowDown" }))).toBe("ArrowDown");
    expect(logicalKey(ev({ key: " ", code: "Space" }))).toBe(" ");
  });

  it("falls back to the character when there is no usable code", () => {
    // an on-screen keyboard, a synthetic event, an older browser
    expect(logicalKey(ev({ key: "d" }))).toBe("d");
    expect(logicalKey(ev({ key: "D", code: "" }))).toBe("d");
    expect(logicalKey(ev({ key: "Enter", code: "" }))).toBe("Enter");
    // and it cannot invent an English letter out of a Cyrillic character —
    // this is the case `code` exists to cover
    expect(logicalKey(ev({ key: "в" }))).toBe("в");
    expect(BOUND.has(logicalKey(ev({ key: "в" })))).toBe(false);
  });

  it("ignores a modifier key pressed on its own", () => {
    expect(logicalKey(ev({ key: "Shift", code: "ShiftLeft" }))).toBe("Shift");
    expect(logicalKey(ev({ key: "Meta", code: "MetaLeft" }))).toBe("Meta");
  });
});

describe("isSystemChord — the OS keeps its own shortcuts", () => {
  it("skips ⌘Space, which is how the keyboard language gets switched", () => {
    expect(isSystemChord(ev({ key: " ", code: "Space", metaKey: true }))).toBe(true);
    expect(isSystemChord(ev({ key: " ", code: "Space", ctrlKey: true }))).toBe(true);
  });

  it("skips the chords whose letter is also an app shortcut", () => {
    // ⌘Z must not undo a triage decision, ⌘1 must not jump in the list
    expect(isSystemChord(ev({ key: "v", code: "KeyV", metaKey: true }))).toBe(true);
    expect(isSystemChord(ev({ key: "z", code: "KeyZ", metaKey: true }))).toBe(true);
    expect(isSystemChord(ev({ key: "1", code: "Digit1", metaKey: true }))).toBe(true);
    expect(isSystemChord(ev({ key: "d", code: "KeyD", altKey: true }))).toBe(true);
  });

  it("leaves a bare or shifted keystroke to the app", () => {
    expect(isSystemChord(ev({ key: "d", code: "KeyD" }))).toBe(false);
    expect(isSystemChord(ev({ key: "D", code: "KeyD" }))).toBe(false);
  });
});

describe("isTypingTarget", () => {
  it("keeps shortcuts out of anything being typed into", () => {
    expect(isTypingTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isTypingTarget({ tagName: "INPUT" })).toBe(true);
    expect(isTypingTarget({ tagName: "SELECT" })).toBe(true);
    expect(isTypingTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("leaves the rest of the page to the keymap", () => {
    expect(isTypingTarget({ tagName: "BODY" })).toBe(false);
    expect(isTypingTarget({ tagName: "DIV" })).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe("targetHandlesKey — no double-firing on a focused control", () => {
  it("lets a focused button or summary take Enter and Space itself", () => {
    // Enter on a focused summary opens the section natively; a shortcut on
    // top would close it again
    expect(targetHandlesKey({ tagName: "SUMMARY" }, "Enter")).toBe(true);
    expect(targetHandlesKey({ tagName: "BUTTON" }, "Enter")).toBe(true);
    expect(targetHandlesKey({ tagName: "BUTTON" }, " ")).toBe(true);
    expect(targetHandlesKey({ tagName: "A" }, "Enter")).toBe(true);
  });

  it("still runs letter shortcuts with a button focused", () => {
    // clicking Done leaves focus on that button; D must still mark the next one
    expect(targetHandlesKey({ tagName: "BUTTON" }, "d")).toBe(false);
    expect(targetHandlesKey({ tagName: "BUTTON" }, "j")).toBe(false);
  });

  it("gives a focused video its playback keys and nothing else", () => {
    expect(targetHandlesKey({ tagName: "VIDEO" }, " ")).toBe(true);
    expect(targetHandlesKey({ tagName: "VIDEO" }, "ArrowRight")).toBe(true);
    expect(targetHandlesKey({ tagName: "VIDEO" }, "d")).toBe(false);
  });

  it("claims nothing for ordinary elements", () => {
    expect(targetHandlesKey({ tagName: "BODY" }, "Enter")).toBe(false);
    expect(targetHandlesKey(null, "Enter")).toBe(false);
  });
});
