// The part of each monitor that questions are about, in fractions of its width and height.
// Matches Region in src-tauri/src/region.rs. Kept on this computer only.
export type Region = { x: number; y: number; width: number; height: number };

const KEY = "regions";

const isRegion = (value: unknown): value is Region => {
  const { x, y, width, height } = (value ?? {}) as Region;
  return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0;
};

function savedRegions(): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") ?? {};
  } catch {
    return {}; // not readable, so nothing is saved
  }
}

export function savedRegion(monitor: string): Region | null {
  const region = savedRegions()[monitor];
  return isRegion(region) ? region : null;
}

// Without a region, that monitor goes back to the whole screen.
export function saveRegion(monitor: string, region: Region | null) {
  const { [monitor]: _, ...others } = savedRegions();
  localStorage.setItem(KEY, JSON.stringify(region ? { ...others, [monitor]: region } : others));
}
