
// ============================================
// track-manager.js
// 走行履歴の分類・連続区間の生成・API使用量の試算
// ============================================


// ============================================
// 1. 走行履歴管理の設定値
// ============================================

const TRACK_MANAGER_CONFIG = Object.freeze({

    // 地点間の最大距離
    MAX_DISTANCE_M: 200,

    // 地点間の最大時間間隔
    MAX_TIME_GAP_MS: 10 * 60 * 1000,

    // マップマッチングに必要な最低地点数
    MIN_MATCH_POINTS: 2,

    // 1回のAPIリクエストの最大地点数
    BATCH_SIZE: 50

});


// ============================================
// 2. GPS地点を走行IDごとに分類
// ============================================

function groupPointsByTrackId(points) {

    if (!Array.isArray(points)) {
        throw new TypeError(
            "GPSデータは配列で指定してください"
        );
    }

    const tracks = new Map();

    let invalidCount = 0;

    let noIdCount = 0;

    for (const p of points) {

        if (!p || !createGPSPointKey(p)) {

            invalidCount++;
            continue;

        }

        if (
            typeof p.trackId !== "string" ||
            !p.trackId.trim()
        ) {

            noIdCount++;
            continue;

        }

        if (!tracks.has(p.trackId)) {

            tracks.set(p.trackId, []);

        }

        tracks.get(p.trackId).push(p);

    }

    return {

        tracks,

        invalidCount,

        noIdCount

    };

}


// ============================================
// 3. 1つの走行履歴を連続区間に分割
// ============================================

function splitTrackIntoSections(
    trackId,
    trackPoints,
    options = {}
) {

    const maxDistanceM =
        options.maxDistanceM ??
        TRACK_MANAGER_CONFIG.MAX_DISTANCE_M;

    const maxTimeGapMs =
        options.maxTimeGapMs ??
        TRACK_MANAGER_CONFIG.MAX_TIME_GAP_MS;

    if (
        !Number.isFinite(maxDistanceM) ||
        maxDistanceM <= 0 ||
        !Number.isFinite(maxTimeGapMs) ||
        maxTimeGapMs <= 0
    ) {

        throw new Error(
            "連続区間の分割条件が不正です"
        );

    }

    if (!Array.isArray(trackPoints)) {

        throw new TypeError(
            "走行履歴は配列で指定してください"
        );

    }

    //GPX内のもとの記録順序を利用できるか確認
    const hasGpxOrder =
        trackPoints.length > 0 &&
        trackPoints.every(p => 
            Number.isInteger(p.gpxSegmentIndex) &&
            p.gpxSegmentIndex >= 1 &&
            Number.isInteger(p.gpxPointIndex) &&
            p.gpxPointIndex >= 1 &&
            typeof p.gpxSegmentId === "string" &&
            p.gpxSegmentId.trim() !== ""
        );

    const sorted = [...trackPoints].sort((a, b) =>{
        if (hasGpxOrder) {
            return (
                a.gpxSegmentIndex - b.gpxSegmentIndex ||
                a.gpxPointIndex - b.gpxPointIndex
            );
        }
        return(
            new Date(a.time).getTime() - new Date(b.time).getTime()
        );
    });

    const sections = [];

    const splitReasons = {
        distance: 0,
        time: 0,
        sameTime: 0,
        gpxSegment: 0,
        gpxPoint: 0,
        total: 0
    };

    let currentSection = [];

    let sectionIndex = 0;

    // 現在の区間を登録
    function saveSection() {

        if (currentSection.length === 0) {
            return;
        }

        sectionIndex++;

        sections.push({

            trackId,

            sectionId:
                `${trackId}_section_${sectionIndex}`,

            sectionIndex,

            points: currentSection,

            pointCount: currentSection.length,

            source:
                currentSection[0].trackSource ||
                "未設定"

        });

        currentSection = [];

    }

    // 隣接するGPS地点を確認
    for (let i = 0; i < sorted.length; i++) {

        const curr = sorted[i];

        if (i > 0) {

            const prev = sorted[i - 1];

            const distance = getDistanceMeters(

                prev.lat,

                prev.lon,

                curr.lat,

                curr.lon

            );

            const timeGap =

                new Date(curr.time).getTime() -

                new Date(prev.time).getTime();

            const distanceGap =
                distance > maxDistanceM;

            const longTimeGap =
                timeGap > maxTimeGapMs;

            const sameTimeGap =
                timeGap <= 0;

            //GPXの連続区間IDを取得
            const prevSegmentId = prev.gpxSegmentId ?? null;

            const currSegmentId = curr.gpxSegmentId ?? null;

            //異なるGPX連続区間は接続しない
            const gpxSegmentGap = prevSegmentId !== currSegmentId;

            //GPX内のもとの地点番号を取得
            const prevPointIndex = prev.gpxPointIndex ?? null;
            const currPointIndex = curr.gpxPointIndex ?? null;

            //おなじGPX連続区間内で地点番号の欠落を確認
            const gpxPointGap = !gpxSegmentGap && (
                prevPointIndex !== null ||
                currPointIndex !== null
            ) &&
            (
                !Number.isInteger(prevPointIndex) ||
                !Number.isInteger(currPointIndex) ||
                prevPointIndex < 1 || 
                currPointIndex < 1 ||
                currPointIndex !== prevPointIndex + 1
            );

            if (distanceGap) {
                splitReasons.distance++;
            }

            if (longTimeGap) {
                splitReasons.time++;
            }

            if (sameTimeGap) {
                splitReasons.sameTime++;
            }

            if (gpxSegmentGap) {
                splitReasons.gpxSegment++;
            }

            if (gpxPointGap) {
                splitReasons.gpxPoint++;
            }

            // 複数の条件に該当しても
            // 分割は1回だけ行う
            if (
                distanceGap ||
                longTimeGap ||
                sameTimeGap ||
                gpxSegmentGap ||
                gpxPointGap
            ) {

                splitReasons.total++;

                saveSection();

            }

        }

        currentSection.push(curr);

    }

    // 最後の区間を登録
    saveSection();

    return {
        sections,
        splitReasons
    };

}


// ============================================
// 4. 全走行履歴から連続区間を生成
// ============================================

function buildTrackSections(
    points,
    options = {}
) {

    const grouped =
        groupPointsByTrackId(points);

    const sections = [];

    const splitTrackIds = new Set();

    const splitReasons = {
        distance: 0,
        time: 0,
        sameTime: 0,
        gpxSegment: 0,
        gpxPoint: 0,
        total: 0
    };

    for (
        const [trackId, trackPoints]
        of grouped.tracks
    ) {

        const result =splitTrackIntoSections(
            trackId,
            trackPoints,
            options
        );

        for (const section of result.sections) {

            sections.push(section);

        }

        splitReasons.distance +=
            result.splitReasons.distance;

        splitReasons.time +=
            result.splitReasons.time;

        splitReasons.sameTime +=
            result.splitReasons.sameTime;

        splitReasons.gpxSegment += 
            result.splitReasons.gpxSegment;

        splitReasons.gpxPoint +=
            result.splitReasons.gpxPoint;

        splitReasons.total +=
            result.splitReasons.total;

        if (result.splitReasons.total > 0) {

            splitTrackIds.add(trackId);

        }

    }

    return {

        tracks: grouped.tracks,

        sections,

        splitTrackIds,

        splitReasons,

        invalidCount: grouped.invalidCount,

        noIdCount: grouped.noIdCount

    };

}


// ============================================
// 5. マップマッチング候補区間を抽出
// ============================================

function getMatchingSections(
    sections,
    minPoints =
        TRACK_MANAGER_CONFIG.MIN_MATCH_POINTS
) {

    if (!Array.isArray(sections)) {

        throw new TypeError(
            "連続区間は配列で指定してください"
        );

    }

    if (
        !Number.isInteger(minPoints) ||
        minPoints < 2
    ) {

        throw new Error(
            "最低地点数は2以上の整数にしてください"
        );

    }

    const matchingSections = [];

    const excludedSections = [];

    for (const section of sections) {

        if (
            section.pointCount >= minPoints
        ) {

            matchingSections.push(section);

        } else {

            excludedSections.push(section);

        }

    }

    const sumPoints = list =>

        list.reduce(

            (sum, section) =>
                sum + section.pointCount,

            0

        );

    return {

        matchingSections,

        excludedSections,

        matchingPointCount:
            sumPoints(matchingSections),

        excludedPointCount:
            sumPoints(excludedSections)

    };

}


// ============================================
// 6. APIリクエスト数の試算
// ============================================

function estimateMatchingRequests(
    sections,
    batchSize =
        TRACK_MANAGER_CONFIG.BATCH_SIZE
) {

    if (!Array.isArray(sections)) {

        throw new TypeError(
            "連続区間は配列で指定してください"
        );

    }

    if (
        !Number.isInteger(batchSize) ||
        batchSize < 2 ||
        batchSize > 100
    ) {

        throw new Error(
            "バッチサイズは2〜100の整数にしてください"
        );

    }

    let requestCount = 0;

    let overlapCount = 0;

    let totalPoints = 0;

    let singleRequestSections = 0;

    let multipleRequestSections = 0;

    let maxRequestsPerSection = 0;

    const sectionResults = [];

    for (const section of sections) {

        const pointCount =
            section.pointCount;

        if (
            !Number.isInteger(pointCount) ||
            pointCount < 0
        ) {

            throw new Error(
                "連続区間の地点数が不正です"
            );

        }

        if (pointCount < 2) {
            continue;
        }

        const count = Math.ceil(

            (pointCount - 1) /
            (batchSize - 1)

        );

        requestCount += count;

        overlapCount += count - 1;

        totalPoints += pointCount;

        maxRequestsPerSection = Math.max(

            maxRequestsPerSection,

            count

        );

        if (count === 1) {

            singleRequestSections++;

        } else {

            multipleRequestSections++;

        }

        sectionResults.push({

            trackId: section.trackId,

            sectionId: section.sectionId,

            pointCount,

            requestCount: count

        });

    }

    return {

        batchSize,

        requestCount,

        overlapCount,

        totalPoints,

        submittedPoints:
            totalPoints + overlapCount,

        singleRequestSections,

        multipleRequestSections,

        maxRequestsPerSection,

        sectionResults

    };

}
