// How the panel looks, as set with the "Aa" button in Panel.tsx. Kept on this computer only.
export type Look = { size: number; opacity: number };

const KEY = "panel-look";
export const USUAL_SIZE = 15; // the text size in pixels that Panel.css is drawn for
export const SIZE = { min: 13, max: 21, step: 2 };
export const OPACITY = { min: 70, max: 100, step: 2 }; // any lower, and a page behind drowns the text

const within = (value: unknown, { min, max }: { min: number; max: number }, usual: number) =>
  typeof value === "number" && value >= min && value <= max ? value : usual;

export function savedLook(): Look {
  let saved: Partial<Look> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    // Not readable, so the usual look it is.
  }
  return { size: within(saved?.size, SIZE, USUAL_SIZE), opacity: within(saved?.opacity, OPACITY, 92) };
}

export const saveLook = (look: Look) => localStorage.setItem(KEY, JSON.stringify(look));
