import type { IDm, ISet } from './index';
/** Pure, size-independent compilation. Self-contained for execution in the parser worker. */
export default function prepareDanmaku(dm: IDm, easing = 'linear') {
    const valueStarts = new WeakMap<NonNullable<IDm['def2set']>[string], { length: number; last: number }>();
    // Object methods need no bundler-generated function-name helpers inside
    // the serialized body (including builds with esbuild keepNames enabled).
    const helpers = {
        extend(child: any, parent: any) {
            const cp: any = {};
            for (const k in child) if (child.hasOwnProperty(k)) cp[k] = child[k];
            for (const k in parent) if (parent.hasOwnProperty(k)) cp[k] = parent[k];
            return cp;
        },
        getValueStart(groupIndex: number, setIndex: number, d2f: NonNullable<IDm["def2set"]>[string]): any {
            if (groupIndex < 1 || setIndex < 1) return null;
            const previous = valueStarts.get(d2f) || { length: 0, last: -1 };
            // Compilation only appends to this array. Index each prior value
            // once, while preserving the original groupIndex search boundary.
            while (previous.length < setIndex) {
                const value = d2f[previous.length].valueEnd;
                if (value && Object.keys(value).length) previous.last = previous.length;
                previous.length++;
            }
            valueStarts.set(d2f, previous);
            return previous.last >= 0 && previous.last >= setIndex - groupIndex ? d2f[previous.last].valueEnd : null;
        },
    };
    /*
     * tidy up animations
     * def2set = { defname: [animations] }
     */
    const defsByName = new Map<string, NonNullable<IDm["defs"]>[number]>();
    const byTarget = new Map<string, {
        set: ISet;
        type: string;
        group: number;
        itemIndex: number;
        delay: number;
    }[]>();
    for (const def of dm.defs!)
        if (!defsByName.has(def.name))
            defsByName.set(def.name, def);
    for (let group = 0; group < dm.sets!.length; group++) {
        const statement = dm.sets![group];
        const items: ISet[] = statement.type === "Unit" ? [statement as ISet] : statement.items || [];
        let delay = 0;
        for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
            const set = items[itemIndex];
            const list = byTarget.get(set.targetName!) || [];
            list.push({ set, type: statement.type, group, itemIndex, delay: statement.type === "Serial" ? delay : 0 });
            byTarget.set(set.targetName!, list);
            if (statement.type === "Serial")
                delay += set.duration!;
        }
    }
    dm.def2set = {};
    for (const def of dm.defs!) {
        const name = def.name;
        const animations: NonNullable<IDm['def2set']>[string] = [];
        dm.def2set[name] = animations;
        let index = 0;
        for (const entry of byTarget.get(name) || []) {
            const { set, type, group, itemIndex, delay } = entry;
            if (type !== "Unit" && type !== "Serial" && type !== "Parallel")
                continue;
            const animation: NonNullable<IDm["def2set"]>[string][number] = {
                name: "bas-" + dm.dmid + "-" + name + "-" + index,
                valueEnd: type === "Unit" ? set.attrs : helpers.extend(helpers.getValueStart(itemIndex, index, animations), set.attrs),
                easing: set.defaultEasing || easing,
                duration: set.duration! / 1000, delay: delay / 1000, group,
            };
            if (type === "Serial") {
                // Preserve the exact property insertion order of the original representation.
                const valueStart = helpers.getValueStart(itemIndex, index, animations);
                animations.push({ name: animation.name, valueStart, valueEnd: animation.valueEnd, easing: animation.easing, duration: animation.duration, delay: animation.delay, group });
            }
            else
                animations.push(animation);
            index++;
        }
    }
    // 空动画，用来计算存活时间
    for (const name in dm.def2set) {
        if ({}.hasOwnProperty.call(dm.def2set, name)) {
            const defs = defsByName.get(name)!;
            if (defs['attrs']!['duration']) {
                dm.def2set[name].push({
                    name: `bas-${dm.dmid}-${name}-duration`,
                    valueEnd: {},
                    easing: 'linear',
                    duration: defs['attrs']!['duration'] / 1000,
                    delay: 0,
                    group: -1,
                });
            }
            else if (dm.def2set[name].length === 0) {
                dm.def2set[name].push({
                    name: `bas-${dm.dmid}-${name}-0`,
                    valueEnd: {},
                    easing: 'linear',
                    duration: 4,
                    delay: 0,
                    group: -1,
                });
            }
        }
    }
    dm.duration = 0;
    for (const name in dm.def2set) {
        if ({}.hasOwnProperty.call(dm.def2set, name)) {
            // 解决属性冲突
            dm.setsIntervals = {}; // 保存每个属性动画的时间段
            let d2sLength = dm.def2set[name].length;
            // Empty lifetime animations have no conflicting properties. One modifying
            // group cannot conflict with itself; retain identical interval output.
            const groups = new Set(dm.def2set[name].filter(a => a.valueEnd && Object.keys(a.valueEnd).length).map(a => a.group));
            const singleGroup = groups.size <= 1;
            for (let i = 0; i < d2sLength; i++) {
                if (dm.def2set[name][i]) {
                    // 动画运行时间区间
                    const time = [
                        parseFloat(dm.def2set[name][i].delay!.toFixed(10)),
                        parseFloat((dm.def2set[name][i].delay! + dm.def2set[name][i].duration!).toFixed(10)),
                        dm.def2set[name][i].group,
                    ];
                    // 遍历元素所有变化属性
                    for (let attr in dm.def2set[name][i]['valueEnd']) {
                        if (dm.def2set[name][i]['valueEnd'].hasOwnProperty(attr)) {
                            if (['x', 'y', 'rotateX', 'rotateY', 'rotateZ', 'scale'].indexOf(attr) !== -1) {
                                attr = 'transform';
                            }
                            if (dm.setsIntervals[attr]) {
                                if (singleGroup) {
                                    dm.setsIntervals[attr].push(time);
                                    continue;
                                }
                                // 遍历该属性变化时间段
                                let length = dm.setsIntervals[attr].length;
                                for (let j = 0; j < length; j++) {
                                    if (dm.setsIntervals[attr][j]) {
                                        const currentGroup = dm.setsIntervals[attr][j][2];
                                        // 出现冲突
                                        if (dm.def2set[name][i].group !== currentGroup &&
                                            ((dm.setsIntervals[attr][j][0] > time[0]! &&
                                                dm.setsIntervals[attr][j][0] < time[1]!) ||
                                                (dm.setsIntervals[attr][j][1] > time[0]! &&
                                                    dm.setsIntervals[attr][j][1] < time[1]!) ||
                                                (dm.setsIntervals[attr][j][0] <= time[0]! &&
                                                    dm.setsIntervals[attr][j][1] >= time[1]! &&
                                                    !(dm.setsIntervals[attr][j][0] ===
                                                        dm.setsIntervals[attr][j][1]))) &&
                                            !(time[0] === time[1])) {
                                            console.warn(`BAS: attribute conflict, name: ${name} attr: ${attr} time: ${time} ${dm.setsIntervals[attr][j]}`);
                                            dm.setsIntervals[attr] = dm.setsIntervals[attr].filter((item: (number | string)[]) => item[2] !== currentGroup);
                                            dm.def2set[name] = dm.def2set[name].filter((item) => item.group !== currentGroup); // 清除同组动画
                                            j -= length - dm.setsIntervals[attr].length; // length 已改变，更新循环
                                            length = dm.setsIntervals[attr].length;
                                            i -= d2sLength - dm.def2set[name].length;
                                            d2sLength = dm.def2set[name].length;
                                        }
                                    }
                                }
                                dm.setsIntervals[attr].push(time);
                            }
                            else {
                                dm.setsIntervals[attr] = [time];
                            }
                        }
                    }
                }
            }
            // 计算 duration
            for (let i = 0; i < dm.def2set[name].length; i++) {
                const dura = dm.def2set[name][i].delay! + dm.def2set[name][i].duration!;
                if (dura > dm.duration) {
                    dm.duration = dura;
                }
            }
        }
    }
}
