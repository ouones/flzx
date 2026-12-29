import type { GlobeFilterSelection, GlobeSelection } from "../globe/model.ts";

export interface MapKeyTarget {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

export type MapKeyAction =
  | { kind: "clear" }
  | { kind: "select"; selection: GlobeFilterSelection }
  | { kind: "reset" };

const NATIVE_SELECTOR =
  "[data-globe-card], input, textarea, select, [contenteditable='true'], [role='combobox'], [role='textbox'], [role='listbox']";

export function isNativeMapControl(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const node = target as MapKeyTarget;
  const tag = (node.tagName ?? "").toUpperCase();

  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable) return true;
  if (typeof node.closest === "function") {
    try {
      if (node.closest(NATIVE_SELECTOR)) return true;
    } catch {
      // Ignore fake DOM targets in unit tests.
    }
  }
  const role = node.getAttribute?.("role") ?? "";

  if (
    role === "combobox" ||
    role === "textbox" ||
    role === "listbox" ||
    role === "searchbox"
  ) {
    return true;
  }

  return false;
}

/** Keyboard semantics shared by map stage, markers, routes and side panel. */
export function mapKeyboardAction(
  key: string,
  selection: GlobeSelection | null,
  target: unknown,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean } = {},
): MapKeyAction | null {
  if (modifiers.ctrlKey || modifiers.metaKey || modifiers.altKey) return null;
  if (isNativeMapControl(target)) return null;

  if (key === "Escape") {
    if (!selection) return null;
    if (selection.kind === "line" && selection.parent) {
      return { kind: "select", selection: selection.parent };
    }

    return { kind: "clear" };
  }

  if (key === "Home" || key === "0") return { kind: "reset" };

  return null;
}
