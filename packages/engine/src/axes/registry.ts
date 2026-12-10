import type { Axis, CategoryMeta } from '../types.ts';

const axes = new Map<string, Axis>();

/** Register an axis. Throws on duplicate ids. */
export function registerAxis(axis: Axis): void {
  if (axes.has(axis.id)) throw new Error(`Axis "${axis.id}" is already registered`);
  axes.set(axis.id, axis);
}

/** Throws if the axis id is unknown. */
export function getAxis(id: string): Axis {
  const axis = axes.get(id);
  if (!axis) throw new Error(`Unknown axis "${id}"`);
  return axis;
}

export function hasAxis(id: string): boolean {
  return axes.has(id);
}

/** All registered axes, in registration order. */
export function listAxes(): Axis[] {
  return [...axes.values()];
}

/** True when the category has every field the axis requires. */
export function axisFitsCategory(axis: Axis, category: CategoryMeta): boolean {
  return axis.requiredFields.every((f) => category.available_fields.includes(f));
}
