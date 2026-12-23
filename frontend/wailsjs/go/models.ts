export namespace bilibili {
	
	export class EpisodeInfo {
	    index: number;
	    page: number;
	    cid: number;
	    bvid: string;
	    aid: number;
	    epid: number;
	    title: string;
	    longTitle: string;
	    duration: number;
	    durationStr: string;
	    cover: string;
	    badge: string;
	    videoTitle?: string;
	    partCount?: number;
	    requiresAccessCheck?: boolean;
	
	    static createFrom(source: any = {}) {
	        return new EpisodeInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.index = source["index"];
	        this.page = source["page"];
	        this.cid = source["cid"];
	        this.bvid = source["bvid"];
	        this.aid = source["aid"];
	        this.epid = source["epid"];
	        this.title = source["title"];
	        this.longTitle = source["longTitle"];
	        this.duration = source["duration"];
	        this.durationStr = source["durationStr"];
	        this.cover = source["cover"];
	        this.badge = source["badge"];
	        this.videoTitle = source["videoTitle"];
	        this.partCount = source["partCount"];
	        this.requiresAccessCheck = source["requiresAccessCheck"];
	    }
	}
	export class CollectionVideo {
	    index: number;
	    title: string;
	    bvid: string;
	    parts: EpisodeInfo[];
	
	    static createFrom(source: any = {}) {
	        return new CollectionVideo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.index = source["index"];
	        this.title = source["title"];
	        this.bvid = source["bvid"];
	        this.parts = this.convertValues(source["parts"], EpisodeInfo);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class FavoriteFolder {
	    id: number;
	    title: string;
	    count: number;
	
	    static createFrom(source: any = {}) {
	        return new FavoriteFolder(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.title = source["title"];
	        this.count = source["count"];
	    }
	}
	export class LibraryItem {
	    key: string;
	    url: string;
	    title: string;
	    subtitle: string;
	    cover: string;
	    owner: string;
	    durationStr: string;
	    time: number;
	    parts: number;
	    invalid: boolean;
	
	    static createFrom(source: any = {}) {
	        return new LibraryItem(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.key = source["key"];
	        this.url = source["url"];
	        this.title = source["title"];
	        this.subtitle = source["subtitle"];
	        this.cover = source["cover"];
	        this.owner = source["owner"];
	        this.durationStr = source["durationStr"];
	        this.time = source["time"];
	        this.parts = source["parts"];
	        this.invalid = source["invalid"];
	    }
	}
	export class LibraryPage {
	    items: LibraryItem[];
	    next: string;
	    hasMore: boolean;
	
	    static createFrom(source: any = {}) {
	        return new LibraryPage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.items = this.convertValues(source["items"], LibraryItem);
	        this.next = source["next"];
	        this.hasMore = source["hasMore"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class PlaybackError {
	    kind: string;
	    message: string;
	    hint: string;
	    detail?: string;
	
	    static createFrom(source: any = {}) {
	        return new PlaybackError(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.kind = source["kind"];
	        this.message = source["message"];
	        this.hint = source["hint"];
	        this.detail = source["detail"];
	    }
	}
	export class QualityOption {
	    id: number;
	    label: string;
	    codecs: string;
	    isVipRequired: boolean;
	    isLoginRequired: boolean;
	    isAvailable: boolean;
	
	    static createFrom(source: any = {}) {
	        return new QualityOption(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.label = source["label"];
	        this.codecs = source["codecs"];
	        this.isVipRequired = source["isVipRequired"];
	        this.isLoginRequired = source["isLoginRequired"];
	        this.isAvailable = source["isAvailable"];
	    }
	}
	export class PlaybackInfo {
	    qualities: QualityOption[];
	    error?: PlaybackError;
	
	    static createFrom(source: any = {}) {
	        return new PlaybackInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.qualities = this.convertValues(source["qualities"], QualityOption);
	        this.error = this.convertValues(source["error"], PlaybackError);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class PreviewTrack {
	    urls: string[];
	    mime: string;
	    codecs: string;
	    index: string;
	    source: string;
	
	    static createFrom(source: any = {}) {
	        return new PreviewTrack(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.urls = source["urls"];
	        this.mime = source["mime"];
	        this.codecs = source["codecs"];
	        this.index = source["index"];
	        this.source = source["source"];
	    }
	}
	export class PreviewQuality {
	    id: number;
	    label: string;
	    mp4: string[];
	    video: PreviewTrack[];
	
	    static createFrom(source: any = {}) {
	        return new PreviewQuality(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.label = source["label"];
	        this.mp4 = source["mp4"];
	        this.video = this.convertValues(source["video"], PreviewTrack);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class PreviewInfo {
	    qualities: PreviewQuality[];
	    audio: PreviewTrack[];
	
	    static createFrom(source: any = {}) {
	        return new PreviewInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.qualities = this.convertValues(source["qualities"], PreviewQuality);
	        this.audio = this.convertValues(source["audio"], PreviewTrack);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	
	export class QRCodeInfo {
	    url: string;
	    qrcodeKey: string;
	
	    static createFrom(source: any = {}) {
	        return new QRCodeInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.url = source["url"];
	        this.qrcodeKey = source["qrcodeKey"];
	    }
	}
	export class QRStatus {
	    code: number;
	    message: string;
	    isSuccess: boolean;
	    isExpired: boolean;
	
	    static createFrom(source: any = {}) {
	        return new QRStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.code = source["code"];
	        this.message = source["message"];
	        this.isSuccess = source["isSuccess"];
	        this.isExpired = source["isExpired"];
	    }
	}
	
	export class UserInfo {
	    isLogin: boolean;
	    mid: number;
	    uname: string;
	    face: string;
	    level: number;
	    vipType: number;
	    vipStatus: number;
	    vipLabel: string;
	    vipDueDate: number;
	    vipDueStr: string;
	    money: number;
	
	    static createFrom(source: any = {}) {
	        return new UserInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.isLogin = source["isLogin"];
	        this.mid = source["mid"];
	        this.uname = source["uname"];
	        this.face = source["face"];
	        this.level = source["level"];
	        this.vipType = source["vipType"];
	        this.vipStatus = source["vipStatus"];
	        this.vipLabel = source["vipLabel"];
	        this.vipDueDate = source["vipDueDate"];
	        this.vipDueStr = source["vipDueStr"];
	        this.money = source["money"];
	    }
	}
	export class VideoDetail {
	    type: string;
	    seasonId: number;
	    bvid: string;
	    aid: number;
	    title: string;
	    cover: string;
	    description: string;
	    duration: number;
	    durationStr: string;
	    pubDate: number;
	    ownerName: string;
	    ownerFace: string;
	    ownerMid: number;
	    viewCount: number;
	    likeCount: number;
	    danmakuCount: number;
	    isCollection: boolean;
	    totalParts: number;
	    episodes: EpisodeInfo[];
	    defaultPage: number;
	    hasLinkedEpisode: boolean;
	    collectionTitle: string;
	    collectionId?: number;
	    collectionIncomplete?: boolean;
	    collectionVideos?: Record<string, CollectionVideo>;
	    isDefaultPart: boolean;
	
	    static createFrom(source: any = {}) {
	        return new VideoDetail(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.type = source["type"];
	        this.seasonId = source["seasonId"];
	        this.bvid = source["bvid"];
	        this.aid = source["aid"];
	        this.title = source["title"];
	        this.cover = source["cover"];
	        this.description = source["description"];
	        this.duration = source["duration"];
	        this.durationStr = source["durationStr"];
	        this.pubDate = source["pubDate"];
	        this.ownerName = source["ownerName"];
	        this.ownerFace = source["ownerFace"];
	        this.ownerMid = source["ownerMid"];
	        this.viewCount = source["viewCount"];
	        this.likeCount = source["likeCount"];
	        this.danmakuCount = source["danmakuCount"];
	        this.isCollection = source["isCollection"];
	        this.totalParts = source["totalParts"];
	        this.episodes = this.convertValues(source["episodes"], EpisodeInfo);
	        this.defaultPage = source["defaultPage"];
	        this.hasLinkedEpisode = source["hasLinkedEpisode"];
	        this.collectionTitle = source["collectionTitle"];
	        this.collectionId = source["collectionId"];
	        this.collectionIncomplete = source["collectionIncomplete"];
	        this.collectionVideos = this.convertValues(source["collectionVideos"], CollectionVideo, true);
	        this.isDefaultPart = source["isDefaultPart"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

export namespace config {
	
	export class Settings {
	    downloadDir: string;
	    defaultQuality: string;
	    defaultCodec: string;
	    maxConcurrent: number;
	    threadsPerTask: number;
	    downloadLimitKB: number;
	    autoMerge: boolean;
	    deleteTempFiles: boolean;
	    autoClipboard: boolean;
	    fileNameTemplate: string;
	    theme: string;
	
	    static createFrom(source: any = {}) {
	        return new Settings(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.downloadDir = source["downloadDir"];
	        this.defaultQuality = source["defaultQuality"];
	        this.defaultCodec = source["defaultCodec"];
	        this.maxConcurrent = source["maxConcurrent"];
	        this.threadsPerTask = source["threadsPerTask"];
	        this.downloadLimitKB = source["downloadLimitKB"];
	        this.autoMerge = source["autoMerge"];
	        this.deleteTempFiles = source["deleteTempFiles"];
	        this.autoClipboard = source["autoClipboard"];
	        this.fileNameTemplate = source["fileNameTemplate"];
	        this.theme = source["theme"];
	    }
	}

}

export namespace downloader {
	
	export class DownloadRequest {
	    bvid: string;
	    aid: number;
	    epid?: number;
	    ssid?: number;
	    title: string;
	    cover: string;
	    sourcePage?: number;
	    isBangumi: boolean;
	    isCheese: boolean;
	    targetQuality: string;
	    targetCodec: string;
	    episodes: number[];
	    nestedVideos?: string[];
	    expectedQualities?: Record<number, number>;
	    collectionId?: number;
	    isCollection?: boolean;
	
	    static createFrom(source: any = {}) {
	        return new DownloadRequest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.bvid = source["bvid"];
	        this.aid = source["aid"];
	        this.epid = source["epid"];
	        this.ssid = source["ssid"];
	        this.title = source["title"];
	        this.cover = source["cover"];
	        this.sourcePage = source["sourcePage"];
	        this.isBangumi = source["isBangumi"];
	        this.isCheese = source["isCheese"];
	        this.targetQuality = source["targetQuality"];
	        this.targetCodec = source["targetCodec"];
	        this.episodes = source["episodes"];
	        this.nestedVideos = source["nestedVideos"];
	        this.expectedQualities = source["expectedQualities"];
	        this.collectionId = source["collectionId"];
	        this.isCollection = source["isCollection"];
	    }
	}
	export class DownloadTask {
	    id: string;
	    bvid: string;
	    aid: number;
	    cid: number;
	    epid: number;
	    isBangumi: boolean;
	    isCheese: boolean;
	    title: string;
	    partTitle: string;
	    collectionId?: number;
	    collectionTitle?: string;
	    videoTitle?: string;
	    partPage?: number;
	    partCount?: number;
	    cover: string;
	    sourceUrl: string;
	    targetQuality: string;
	    targetCodec: string;
	    qualityId: number;
	    qualityLabel: string;
	    codec: string;
	    status: string;
	    progress: number;
	    speed: number;
	    speedStr: string;
	    downloadedBytes: number;
	    totalBytes: number;
	    sizeStr: string;
	    etaStr: string;
	    duration: number;
	    errorMsg: string;
	    errorKind?: string;
	    errorHint?: string;
	    errorDetail?: string;
	    createdAt: number;
	    queueOrder: number;
	    resumeOnStartup?: boolean;
	    completedAt: number;
	    outputPath: string;
	    downloadRoot?: string;
	    collectionDir?: string;
	    videoTmpPath: string;
	    audioTmpPath: string;
	
	    static createFrom(source: any = {}) {
	        return new DownloadTask(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.bvid = source["bvid"];
	        this.aid = source["aid"];
	        this.cid = source["cid"];
	        this.epid = source["epid"];
	        this.isBangumi = source["isBangumi"];
	        this.isCheese = source["isCheese"];
	        this.title = source["title"];
	        this.partTitle = source["partTitle"];
	        this.collectionId = source["collectionId"];
	        this.collectionTitle = source["collectionTitle"];
	        this.videoTitle = source["videoTitle"];
	        this.partPage = source["partPage"];
	        this.partCount = source["partCount"];
	        this.cover = source["cover"];
	        this.sourceUrl = source["sourceUrl"];
	        this.targetQuality = source["targetQuality"];
	        this.targetCodec = source["targetCodec"];
	        this.qualityId = source["qualityId"];
	        this.qualityLabel = source["qualityLabel"];
	        this.codec = source["codec"];
	        this.status = source["status"];
	        this.progress = source["progress"];
	        this.speed = source["speed"];
	        this.speedStr = source["speedStr"];
	        this.downloadedBytes = source["downloadedBytes"];
	        this.totalBytes = source["totalBytes"];
	        this.sizeStr = source["sizeStr"];
	        this.etaStr = source["etaStr"];
	        this.duration = source["duration"];
	        this.errorMsg = source["errorMsg"];
	        this.errorKind = source["errorKind"];
	        this.errorHint = source["errorHint"];
	        this.errorDetail = source["errorDetail"];
	        this.createdAt = source["createdAt"];
	        this.queueOrder = source["queueOrder"];
	        this.resumeOnStartup = source["resumeOnStartup"];
	        this.completedAt = source["completedAt"];
	        this.outputPath = source["outputPath"];
	        this.downloadRoot = source["downloadRoot"];
	        this.collectionDir = source["collectionDir"];
	        this.videoTmpPath = source["videoTmpPath"];
	        this.audioTmpPath = source["audioTmpPath"];
	    }
	}
	export class PreviewHead {
	    init: string;
	    index: string;
	
	    static createFrom(source: any = {}) {
	        return new PreviewHead(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.init = source["init"];
	        this.index = source["index"];
	    }
	}

}

export namespace license {
	
	export class LicenseStatus {
	    is_activated: boolean;
	    license_key: string;
	    app_id: string;
	    app_name: string;
	    is_permanent: boolean;
	    // Go type: time
	    expire_at?: any;
	    days_left: number;
	    device_id: string;
	    device_name: string;
	    max_devices: number;
	    activated_devices: number;
	    // Go type: time
	    activated_at?: any;
	    // Go type: time
	    last_verified_at?: any;
	    is_offline_valid: boolean;
	    message: string;
	
	    static createFrom(source: any = {}) {
	        return new LicenseStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.is_activated = source["is_activated"];
	        this.license_key = source["license_key"];
	        this.app_id = source["app_id"];
	        this.app_name = source["app_name"];
	        this.is_permanent = source["is_permanent"];
	        this.expire_at = this.convertValues(source["expire_at"], null);
	        this.days_left = source["days_left"];
	        this.device_id = source["device_id"];
	        this.device_name = source["device_name"];
	        this.max_devices = source["max_devices"];
	        this.activated_devices = source["activated_devices"];
	        this.activated_at = this.convertValues(source["activated_at"], null);
	        this.last_verified_at = this.convertValues(source["last_verified_at"], null);
	        this.is_offline_valid = source["is_offline_valid"];
	        this.message = source["message"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

export namespace main {
	
	export class LicenseResult {
	    success: boolean;
	    message: string;
	    data?: license.LicenseStatus;
	
	    static createFrom(source: any = {}) {
	        return new LicenseResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.success = source["success"];
	        this.message = source["message"];
	        this.data = this.convertValues(source["data"], license.LicenseStatus);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

export namespace updater {
	
	export class State {
	    revision: number;
	    checked: boolean;
	    autoCheck: boolean;
	    currentVersion: string;
	    version: string;
	    notes: string;
	    phase: string;
	    error: string;
	    downloaded: number;
	    total: number;
	    hasUpdate: boolean;
	
	    static createFrom(source: any = {}) {
	        return new State(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.revision = source["revision"];
	        this.checked = source["checked"];
	        this.autoCheck = source["autoCheck"];
	        this.currentVersion = source["currentVersion"];
	        this.version = source["version"];
	        this.notes = source["notes"];
	        this.phase = source["phase"];
	        this.error = source["error"];
	        this.downloaded = source["downloaded"];
	        this.total = source["total"];
	        this.hasUpdate = source["hasUpdate"];
	    }
	}

}

