import '../css/index.less';

import Utils from './utils';
import Renderer from './renderer';
import Parser, { IDef } from './parser';
import ParserWorker from './parser/parser.worker';
import prepareDanmaku from './preprocess';

interface IOption {
    container?: HTMLElement;
    easing?: string;
    visible?: boolean;
    fontFamily?: string;
    timeSyncFunc?: Function | null;
    blockJudge?: Function;
}

export interface IDm {
    defs?: IDef[];
    sets?: [ISet | ISetItems];
    class?: number;
    color?: number;
    date?: number;
    dmid?: string;
    mode?: number;
    size?: number;
    stime: number;
    text: string;
    easing?: string;
    duration?: number;
    def2set?: IDef2set;
    test?: boolean;
    setsIntervals?: any;
}

interface IDef2set {
    [key: string]: ID2S[];
}

interface ID2S {
    name: string;
    valueStart?: any;
    valueEnd: any;
    easing?: string;
    duration?: number;
    delay?: number;
    group?: number;
    [key: string]: any;
}

export interface IPercentNum {
    numType: string;
    value: number;
}

export interface ISet {
    attrs?: any;
    defaultEasing?: string;
    duration?: number;
    targetName?: string;
    type: string;
    items?: ISet[];
}

interface ISetItems {
    items: ISet[];
    type: string;
}

export interface IPlayer {
    pause(): any;
    seek(time: number | string, type?: number, autoSeek?: any): any;
    [key: string]: any;
}

interface IBasParseOptions {
    danmaku: IDm;
    success?: (parsed: IDm) => void;
    error?: (message: string) => void;
    prepare?: boolean;
}

interface IAddOptions {
    dm: IDm | IDm[];
    parsed?: boolean;
    test?: boolean;
    noRefresh?: boolean;
    success?: (dm: IDm) => void;
    error?: () => void;
}

type DocumentHideType = 'hidden' | 'webkitHidden' | 'mozHidden' | 'msHidden' | 'oHidden';

class BasDanmaku {
    private options: IOption;
    private paused = true;
    private sTime = 0;
    private dmList: IDm[] = [];
    private cdmList: IDm[] = [];
    private dmIndex = 0;
    private cTime = 0;
    private pTime = 0;
    private time0 = 0; // 在startTime时间下的视频时间,单位毫秒
    private pauseTime = 0; // 记录暂停时的时间
    private startTime: number;
    private testId = 0;
    private visibleStatus: boolean;
    private wrap: any;
    private player: IPlayer;
    private resolutionWidth!: number;
    private resolutionHeight!: number;
    private testDanmakus: IDm[] = [];
    private worker: Worker[] = [];
    private workerIndex = 0;
    private workerCount = 2;
    private workerDisabled: boolean;
    private frameId?: number;
    private destroyed = false;
    private visibilityEvent?: string;
    private visibilityHandler?: EventListener;
    private workerPending: IBasParseOptions[][] = [];
    private prepared = new WeakSet<IDm>();
    private listVersion = 0;
    private frameVersion = 0;

    inited = false;
    container: HTMLElement;

    constructor(options: IOption = {}, player?: IPlayer) {
        const defaultOptions: IOption = {
            container: <HTMLElement>document.getElementById('player'),
            easing: 'linear',
            visible: true,
            fontFamily: '',
            timeSyncFunc: null,
        };
        this.options = Utils.extend(defaultOptions, options);
        this.player = player!;

        this.container = this.options.container!;
        this.paused = true;
        this.sTime = 0;
        this.inited = false;
        this.dmList = [];
        this.cdmList = [];
        this.dmIndex = 0;
        this.visibleStatus = this.options.visible!;
        this.cTime = 0;
        this.pTime = 0;
        this.time0 = 0; // 在startTime时间下的视频时间,单位毫秒
        this.pauseTime = 0; // 记录暂停时的时间
        this.startTime = new Date().getTime();
        this.testId = 0;

        const version = Utils.browser.version;
        this.workerDisabled =
            (version.safari && !version.safariSupportMSE) ||
            typeof Worker === 'undefined' ||
            version.trident ||
            version.edge ||
            (version.browser === 'chrome' && version.version < 45);
    }

    init() {
        if (this.destroyed) return;
        if (!this.inited) {
            this.wrap = Utils.string2DOM(`<div class="bas-danmaku ${this.paused ? 'bas-danmaku-pause' : ''}"></div>`);

            this.container && this.container.appendChild(this.wrap);
            this.inited = true;

            if (this.resolutionWidth && this.resolutionHeight) {
                this.resize();
            }

            this.render();

            let hidden: DocumentHideType;
            let visibilityChange: string;
            const prefixes = ['webkit', 'moz', 'ms', 'o'];

            if ('hidden' in document) {
                hidden = 'hidden';
                visibilityChange = 'visibilitychange';
            } else {
                for (let i = 0; i < prefixes.length; i++) {
                    if (prefixes[i] + 'Hidden' in document) {
                        hidden = <DocumentHideType>(prefixes[i] + 'Hidden');
                        visibilityChange = prefixes[i] + 'visibilitychange';
                    }
                }
            }

            this.visibilityEvent = visibilityChange!;
            this.visibilityHandler = () => {
                if (!(<any>document)[hidden]) {
                    if (typeof this.options.timeSyncFunc === 'function') {
                        this.seek(this.options.timeSyncFunc() / 1000);
                    }
                }
            };
            document.addEventListener(this.visibilityEvent, this.visibilityHandler);
        }
    }

    add(options: IAddOptions) {
        if (this.destroyed) return;
        if (options.dm instanceof Array) {
            let successCound = 0;
            options.dm.forEach((dan) => {
                this.add({
                    dm: dan,
                    parsed: options.parsed,
                    test: options.test,
                    noRefresh: true,
                    success: (parsed) => {
                        successCound++;
                        if (successCound === (<IDm[]>options.dm).length) {
                            // 全部解析完再 refresh
                            if (!options.noRefresh) {
                                this.refresh();
                            }
                        }
                    },
                    error: () => {
                        successCound++;
                        if (successCound === (<IDm[]>options.dm).length) {
                            if (!options.noRefresh) {
                                this.refresh();
                            }
                        }
                    },
                });
            });
        } else {
            options.dm = $.extend({}, options.dm);
            const version = this.listVersion;

            const callback = (dan: IDm) => {
                if (this.destroyed || version !== this.listVersion) return;
                if (!this.inited) {
                    this.init();
                }
                if (options.test) {
                    this.pretreatDanmaku(dan, true);
                    this.testDanmakus.push(dan);
                    this.drawDanmaku(dan);
                } else {
                    this.pretreatDanmaku(dan);
                    if (dan.stime === -1) {
                        if (this.cTime) {
                            dan.stime = this.cTime / 1000 + 0.1;
                        } else {
                            dan.stime = this.options.timeSyncFunc!() / 1000 + 0.1;
                        }
                    }
                    this.dmList.push(dan);

                    if (this.dmList.length === 1 && !this.paused) {
                        this.play();
                    }
                    if (!options.noRefresh) {
                        this.refresh();
                    }
                }
            };
            if (options.parsed) {
                callback(<IDm>options.dm);
                options.success && options.success(<IDm>options.dm);
            } else {
                this.parse({
                    danmaku: <IDm>options.dm,
                    prepare: !options.test,
                    success: (parsed) => {
                        callback(parsed);
                        options.success && options.success(parsed);
                    },
                    error: () => {
                        options.error && options.error();
                    },
                });
            }
        }
    }

    remove(dmid: string) {
        this.dmList = this.dmList.filter((item) => item.dmid !== dmid);
        this.refresh();
    }

    private pretreatDanmaku(dm: IDm, isTest = false) {
        if (isTest) {
            dm.dmid = 'test' + this.testId++;
            dm.test = true;
            dm.stime = this.options.timeSyncFunc!() / 1000;
        }
        if (!this.prepared.has(dm) || isTest) prepareDanmaku(dm, this.options.easing || 'linear');
    }

    parse(options: IBasParseOptions) {
        if (this.destroyed) return;
        const dm = options.danmaku;
        if (this.workerDisabled) {
            try {
                const parsed = Parser(dm.text);
                dm.defs = parsed.defs;
                dm.sets = parsed.sets;
                options.success && options.success(dm);
            } catch (e: any) {
                console.warn('Error in BAS parser: ', e);
                options.error && options.error(e.message);
            }
        } else {
            if (!this.workerIndex) {
                for (let i = 0; i < this.workerCount; i++) {
                    this.worker[i] = new ParserWorker();
                    this.workerPending[i] = [];
                    // Each worker processes messages in FIFO order, including parse errors.
                    this.worker[i].onmessage = (e) => {
                        if (this.destroyed) return;
                        const request = this.workerPending[i].shift();
                        if (!request) return;
                        if (e.data.error) request.error && request.error(e.data.error);
                        else {
                            if (request.prepare && e.data.__basPrepared) {
                                delete e.data.__basPrepared;
                                this.prepared.add(e.data);
                            }
                            request.success && request.success(e.data);
                        }
                    };
                }
            }
            const workerSlot = this.workerIndex % this.workerCount;
            const workerCurrent = this.worker[workerSlot];
            this.workerPending[workerSlot].push(options);
            workerCurrent.postMessage(options.prepare ? {
                ...dm, __basPrepare: true, __basEasing: this.options.easing || 'linear',
            } : dm);
            this.workerIndex++;
        }
    }

    private render() {
        if (!this.paused && !this.destroyed && this.visibleStatus && this.frameId === undefined) {
            this.frameId = window['requestAnimationFrame'](() => {
                this.frameId = undefined;
                this.render();
            });
            this.renderDanmaku();
        }
    }

    private cancelRender() {
        if (this.frameId !== undefined) {
            window.cancelAnimationFrame(this.frameId);
            this.frameId = undefined;
        }
    }

    private measureSize() {
        return { width: this.wrap.offsetWidth, height: this.wrap.offsetHeight };
    }

    private renderDanmaku() {
        this.updateTime();
        this.refreshCdmList();
        this.drawDanmaku();
    }

    private updateTime() {
        this.pTime = this.cTime;

        // 时间计算这里的计算都在毫秒单位下
        const currentTime = new Date().getTime();
        this.cTime = this.time0 + currentTime - this.startTime;

        // 如果有视频,则对一下时间
        if (typeof this.options.timeSyncFunc === 'function') {
            const vtime = this.options.timeSyncFunc();
            if (Math.abs(vtime - this.cTime) > 1000 || isNaN(this.cTime)) {
                this.cTime = vtime;
                this.pTime = vtime;
                this.time0 = vtime;
                this.startTime = currentTime;
                this.refresh();
            }
        }
    }

    refreshCdmList(force?: boolean) {
        if (!this.visibleStatus) {
            this.clear();
            return;
        }
        if (force) {
            this.refresh();
            return;
        }
        this.cdmList = [];
        if (Math.abs(this.cTime - this.pTime) < 500) {
            for (let i = 0; i < this.dmList.length; i++) {
                if (this.dmList[i].stime >= this.pTime / 1000 && this.dmList[i].stime < this.cTime / 1000) {
                    this.cdmList.push(this.dmList[i]);
                }
            }
        }
    }

    private drawDanmaku(dm: IDm | IDm[] = this.cdmList, startTime = 0, size?: { width: number; height: number }) {
        if (this.visibleStatus && !this.destroyed) {
            if (!this.inited) {
                this.init();
            }

            if (dm instanceof Array) {
                if (!dm.length) return;
                size = size || this.measureSize();
                dm.forEach((dan) => {
                    this.drawDanmaku(dan, 0, size);
                });
            } else {
                const extenddm = $.extend(true, {}, dm);

                const dan = new Renderer({
                    container: this.wrap,
                    dm: extenddm,
                    startTime: startTime,
                    size: size || this.measureSize(),
                    animationEndCallback: (item) => {
                        if (item.dm.test) {
                            this.testDanmakus = this.testDanmakus.filter((d) => d.dmid !== item.dm.dmid);
                        }
                    },
                    player: this.player,
                });

                if (this.options.blockJudge && this.options.blockJudge(dan.dm)) {
                    dan.ele.style.visibility = 'hidden';
                } else {
                    dan.ele.style.visibility = '';
                }
                if (dan.ele) {
                    this.wrap.appendChild(dan.ele);
                }
            }
        }
    }

    play() {
        if (this.destroyed) return;
        if (!this.paused) {
            if (this.dmList.length) this.render();
            return;
        }
        // 恢复时间
        this.time0 = this.pauseTime;
        this.startTime = new Date().getTime();
        this.pauseTime = 0;
        this.paused = false;
        this.wrap && this.wrap.classList.remove('bas-danmaku-pause');
        if (this.dmList.length) {
            if (!this.inited) {
                this.init();
            }
            this.render();
        }
    }

    pause() {
        if (this.destroyed) return;
        this.paused = true;
        this.cancelRender();
        if (!this.inited) {
            this.init();
        }
        this.wrap.classList.add('bas-danmaku-pause');
        // 记录时间
        const currentTime = new Date().getTime();
        this.pauseTime = this.time0 + currentTime - this.startTime;
    }

    toggle() {
        if (this.paused) {
            this.play();
        } else {
            this.pause();
        }
    }

    seek(time: number, inPosition = true) {
        if (this.destroyed) return;
        this.testDanmakus = [];
        this.time0 = time * 1000;
        this.startTime = new Date().getTime();
        if (!this.inited) {
            this.init();
        }
        if (this.dmList.length && this.visibleStatus && this.wrap) {
            this.pTime = time * 1000;
            this.cTime = time * 1000;

            this.clear();

            if (inPosition) {
                this.refresh();
            }
        }
    }

    /**
     * Present an explicitly timed, paused frame using the playback renderer.
     * A false result means a resize/seek/clear superseded this request; callers
     * must retry before capturing. Encoding and frame-rate selection belong to
     * the exporter, not to this engine.
     */
    async renderAt(time: number): Promise<boolean> {
        if (this.destroyed || this.workerPending.some(queue => queue.length)) return false;
        if (!Number.isFinite(time) || time < 0) throw new RangeError('Invalid BAS frame time');
        this.pause();
        const requestedVersion = ++this.frameVersion;
        if (document.fonts) await document.fonts.ready;
        if (this.destroyed || requestedVersion !== this.frameVersion) return false;
        this.pauseTime = time * 1000;
        this.seek(time);
        let version = this.frameVersion;
        if (typeof this.wrap.getAnimations !== 'function') throw new Error('BAS frame capture requires the Web Animations API');
        // Materialize styles so newly used web fonts are requested. If they load
        // now, rebuild parent text measurements from the original numeric data.
        this.wrap.getAnimations({ subtree: true });
        if (document.fonts && document.fonts.status === 'loading') {
            await document.fonts.ready;
            if (this.destroyed || version !== this.frameVersion) return false;
            this.refresh();
            version = this.frameVersion;
        }
        // seek() encodes elapsed media time in each animation's negative delay.
        // Zero is therefore the requested media position, not the script start.
        for (const animation of this.wrap.getAnimations({ subtree: true })) {
            animation.pause();
            animation.currentTime = 0;
        }
        // Allow the existing native animation lifecycle/transient handlers and
        // resulting style changes to settle before a consumer captures pixels.
        await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
        await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
        return !this.destroyed && version === this.frameVersion && !this.workerPending.some(queue => queue.length);
    }

    refresh() {
        if (this.destroyed) return;
        this.clear();
        const time = this.pTime / 1000;
        // All draws in this batch use the same current effective BAS viewport.
        // The next refresh/resize always measures again from unconverted dmList.
        let size: { width: number; height: number } | undefined;
        for (let i = 0; i < this.dmList.length; i++) {
            if (this.dmList[i].stime < time && this.dmList[i].stime + this.dmList[i].duration! > time) {
                size = size || this.measureSize();
                this.drawDanmaku(this.dmList[i], time - this.dmList[i].stime, size);
            }
        }
        for (let i = 0; i < this.testDanmakus.length; i++) {
            if (
                this.testDanmakus[i].stime < time &&
                this.testDanmakus[i].stime + this.testDanmakus[i].duration! > time
            ) {
                size = size || this.measureSize();
                this.drawDanmaku(this.testDanmakus[i], time - this.testDanmakus[i].stime, size);
            }
        }
    }

    visible(value: boolean) {
        if (this.destroyed) return;
        if (value !== this.visibleStatus) {
            if (value) {
                this.visibleStatus = true;
                this.refresh();
                this.render();
            } else {
                this.visibleStatus = false;
                this.cancelRender();
                this.clear();
            }
        }
    }

    clear() {
        this.frameVersion++;
        if (!this.inited) {
            return;
        }
        this.cdmList = [];
        if (this.wrap) {
            this.wrap.innerHTML = '';
        }
    }

    clearList() {
        this.listVersion++;
        this.frameVersion++;
        this.dmList = [];
    }

    resize(width = this.resolutionWidth, height = this.resolutionHeight) {
        if (this.destroyed) return;
        this.resolutionWidth = width;
        this.resolutionHeight = height;
        if (this.inited) {
            const containerWidth = this.container.offsetWidth;
            const containerHeight = this.container.offsetHeight;
            if (containerWidth / width > containerHeight / height) {
                this.wrap.style.width = (((containerHeight / height) * width) / containerWidth) * 100 + '%';
                this.wrap.style.height = '100%';
            } else {
                this.wrap.style.width = '100%';
                this.wrap.style.height = (((containerWidth / width) * height) / containerHeight) * 100 + '%';
            }
        }
        this.refresh();
    }

    /** 销毁实例 */
    destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        this.listVersion++;
        this.paused = true;
        this.cancelRender();
        if (this.visibilityEvent && this.visibilityHandler) {
            document.removeEventListener(this.visibilityEvent, this.visibilityHandler);
        }
        this.worker.forEach(d => {
            d.terminate();
        });
        this.workerPending = [];
        this.worker = [];
        this.clear();
        if (this.wrap) this.wrap.remove();
    }
}

export default BasDanmaku;
