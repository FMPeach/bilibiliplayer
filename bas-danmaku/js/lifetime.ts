import type { IDm } from './index';
import type { IDef } from './parser';

/** Native deadlines that are guaranteed to remove a whole subtree. */
function deadline(dm: IDm, def: IDef): number {
    const animations = dm.def2set![def.name];
    for (const animation of animations) {
        const parts = animation.name.split('-');
        // The existing event handler identifies definitions with this exact
        // name layout. Ambiguous names must keep the original native behavior.
        if (!/^bas-[A-Za-z0-9_]+-[A-Za-z0-9_]+-(?:duration|0)$/.test(animation.name) ||
            parts[1] !== String(dm.dmid) || parts[2] !== def.name) continue;
        if (animation.group !== -1 || animation.delay !== 0 || animation.easing !== 'linear' ||
            !Number.isFinite(animation.duration) || animation.duration! <= 0 ||
            !animation.valueEnd || Object.keys(animation.valueEnd).length ||
            (animation.valueStart && Object.keys(animation.valueStart).length)) continue;
        if (parts[3] === 'duration' || (animations.length === 1 && parts[3] === '0')) return animation.duration!;
    }
    return Infinity;
}

/**
 * A timer-only definition cannot finish while attached if a strictly earlier
 * native ancestor deadline removes it first. Keep its data and DOM; omit only
 * that unreachable animation. Ties and uncertain lifetimes deliberately keep
 * their native animation/event ordering.
 */
export function redundantLifetimes(dm: IDm, definitions: Map<string, IDef>): Set<string> {
    const omitted = new Set<string>();
    if (typeof dm.dmid !== 'string' || !dm.dmid || definitions.size !== dm.defs!.length) return omitted;
    const bounds = new Map<string, number>();
    const own = new Map<string, number>();
    for (const def of definitions.values()) own.set(def.name, deadline(dm, def));

    const subtreeDeadline = (start: IDef): number => {
        const path: IDef[] = [];
        const visited = new Set<string>();
        let current: IDef | undefined = start;
        while (current && !bounds.has(current.name)) {
            if (visited.has(current.name)) return Infinity;
            visited.add(current.name);
            path.push(current);
            const parent: IDef | undefined = definitions.get(current.attrs!.parent!);
            // Only DefText inserts child definitions in the current renderer.
            current = parent?.type === 'DefText' ? parent : undefined;
        }
        let bound = current ? bounds.get(current.name)! : Infinity;
        for (let i = path.length - 1; i >= 0; i--) {
            bound = Math.min(bound, own.get(path[i].name)!);
            bounds.set(path[i].name, bound);
        }
        return bounds.get(start.name)!;
    };

    for (const def of definitions.values()) {
        const animations = dm.def2set![def.name];
        if (animations.length !== 1 || !Number.isFinite(own.get(def.name))) continue;
        const parent = definitions.get(def.attrs!.parent!);
        if (parent?.type === 'DefText' && subtreeDeadline(parent) < own.get(def.name)!) omitted.add(def.name);
    }
    return omitted;
}
