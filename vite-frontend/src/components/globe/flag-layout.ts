export interface FlagBox {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlagLayoutOptions {
  width: number;
  height: number;
  padding?: number;
  gap?: number;
  iterations?: number;
}

export interface FlagPosition {
  x: number;
  y: number;
}

function clamp(value: number, min: number, max: number): number {
  if (min > max) return (min + max) / 2;

  return Math.max(min, Math.min(max, value));
}

/**
 * Resolves overlapping flag nodes into stable, non-overlapping screen positions.
 * The input order does not affect the result so rotation frames do not jitter.
 */
export function layoutFlagNodes(
  flags: readonly FlagBox[],
  options: FlagLayoutOptions,
): Map<string, FlagPosition> {
  const padding = options.padding ?? 4;
  const gap = options.gap ?? 3;
  const iterations = options.iterations ?? 24;
  const positions = [...flags]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((flag) => ({
      key: flag.key,
      width: flag.width,
      height: flag.height,
      x: clamp(
        flag.x,
        padding + flag.width / 2,
        options.width - padding - flag.width / 2,
      ),
      y: clamp(
        flag.y,
        padding + flag.height / 2,
        options.height - padding - flag.height / 2,
      ),
    }));

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let moved = false;

    for (let i = 0; i < positions.length; i += 1) {
      for (let j = i + 1; j < positions.length; j += 1) {
        const a = positions[i];
        const b = positions[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = (a.width + b.width) / 2 + gap - Math.abs(dx);
        const overlapY = (a.height + b.height) / 2 + gap - Math.abs(dy);

        if (overlapX <= 0.001 || overlapY <= 0.001) continue;
        if (overlapX <= overlapY) {
          const direction = dx === 0 ? (a.key < b.key ? 1 : -1) : Math.sign(dx);
          const shift = (overlapX / 2) * direction;

          a.x -= shift;
          b.x += shift;
        } else {
          const direction = dy === 0 ? (a.key < b.key ? 1 : -1) : Math.sign(dy);
          const shift = (overlapY / 2) * direction;

          a.y -= shift;
          b.y += shift;
        }
        moved = true;
      }
    }
    for (const position of positions) {
      position.x = clamp(
        position.x,
        padding + position.width / 2,
        options.width - padding - position.width / 2,
      );
      position.y = clamp(
        position.y,
        padding + position.height / 2,
        options.height - padding - position.height / 2,
      );
    }
    if (!moved) break;
  }

  return new Map(
    positions.map((position) => [
      position.key,
      { x: position.x, y: position.y },
    ]),
  );
}
