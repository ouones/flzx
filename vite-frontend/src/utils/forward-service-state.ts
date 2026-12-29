/** Keeps optimistic and successful service toggle fields in sync on one row. */
export function applyForwardServiceToggleSuccess<
  T extends { id: number; status: number; serviceRunning: boolean },
>(items: T[], id: number, targetState: boolean): T[] {
  return items.map((item) =>
    item.id === id
      ? {
          ...item,
          status: targetState ? 1 : 0,
          serviceRunning: targetState,
        }
      : item,
  );
}

export function applyForwardServiceToggleState<
  T extends { id: number; serviceRunning: boolean },
>(items: T[], id: number, targetState: boolean): T[] {
  return items.map((item) =>
    item.id === id ? { ...item, serviceRunning: targetState } : item,
  );
}
