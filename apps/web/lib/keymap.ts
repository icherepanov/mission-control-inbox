/* ============================================================
 * Keyboard shortcuts, independent of the input language.
 *
 * `e.key` is the CHARACTER the active layout produces. On a
 * Cyrillic layout the D key reports "в", so every letter shortcut
 * goes dead, while Enter and the arrows keep working, because
 * named keys carry no character.
 *
 * `e.code` is the PHYSICAL key: the same "KeyD" on QWERTY, on
 * ЙЦУКЕН and on Dvorak. Reading it first makes every letter
 * shortcut land on the key that is engraved in the same place,
 * whatever the layout is currently typing.
 * ============================================================ */

/** The parts of a KeyboardEvent this module needs — so the keymap is testable
 * without a DOM, and so a synthetic event with no `code` is a normal input. */
export interface KeyLike {
  key: string;
  code?: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

const LETTER = /^Key([A-Z])$/;
const DIGIT = /^(?:Digit|Numpad)([0-9])$/;

/**
 * What a keystroke MEANS, in one canonical form the keymap can compare against:
 * a lowercase letter, a digit, " ", or a named key ("Enter", "Escape",
 * "ArrowDown"). Layout-independent for letters and digits.
 */
export function logicalKey(e: KeyLike): string {
  const code = e.code ?? "";
  const letter = LETTER.exec(code);
  if (letter) return letter[1]!.toLowerCase();
  const digit = DIGIT.exec(code);
  if (digit) return digit[1]!;
  if (code === "Space") return " ";
  if (code === "NumpadEnter") return "Enter";
  // Shift+/ is "?" on a US layout, "," on a Cyrillic one: the physical key decides
  if (code === "Slash" && e.shiftKey) return "?";
  /* Named keys (Enter, Escape, ArrowUp…) report the same `key` on every layout,
   * so they need no translation. This is also the path for an event with no
   * usable `code` at all — an on-screen keyboard, a synthetic event, an older
   * browser — where the character is the only thing there is. */
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}

/**
 * True when the OS or the browser owns this keystroke and the app must keep its
 * hands off.
 *
 * A keymap that ignores modifiers makes ordinary system shortcuts fire app
 * actions: ⌘Z would undo the last triage decision, ⌘1/⌘2 would switch browser
 * tabs AND app tabs, and ⌘Space, which switches the input language on macOS,
 * would count as a plain Space.
 */
export function isSystemChord(e: KeyLike): boolean {
  // Shift is deliberately allowed: Shift+D is still D.
  return !!(e.metaKey || e.ctrlKey || e.altKey);
}

/** Elements that consume typing themselves — a shortcut here would eat the
 * character the person is trying to enter. */
export function isTypingTarget(el: {
  tagName?: string;
  isContentEditable?: boolean;
} | null): boolean {
  if (!el) return false;
  const tag = (el.tagName ?? "").toUpperCase();
  return (
    tag === "TEXTAREA" ||
    tag === "INPUT" ||
    tag === "SELECT" ||
    el.isContentEditable === true
  );
}

/**
 * True when the focused element will act on this key by itself, so the app must
 * not act too.
 *
 * Pressing Enter with a button focused clicks that button; a <summary> toggles
 * its own <details>. Running a shortcut as well would make Enter on a focused
 * summary open the section natively and close it again through the shortcut, so
 * Enter would seem to do nothing. A focused <video> owns Space and the arrows
 * for playback, and nothing else.
 */
export function targetHandlesKey(
  el: { tagName?: string } | null,
  logical: string,
): boolean {
  const tag = (el?.tagName ?? "").toUpperCase();
  if (tag === "VIDEO") return logical === " " || logical.startsWith("Arrow");
  if (tag === "BUTTON" || tag === "SUMMARY" || tag === "A" || tag === "DETAILS") {
    return logical === "Enter" || logical === " ";
  }
  return false;
}
