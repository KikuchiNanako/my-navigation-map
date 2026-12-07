
/**
 * 習熟線分から連続した経路を生成する
 *
 * 通常線分・補完線分を接続し、
 * Roads APIに送信可能な順序付き座標列を作成する。
 *
 * GPSデータベースや既存の習熟線分は変更しない。
 */

const FAMILIAR_PATH_CONFIG = Object.freeze({
    MAX_CONNECTION_DISTANCE_M: 5,
    MAX_CONNECTION_ANGLE_DEG: 30,
    MIN_SCORE_MARGIN: 0.3
});


// ========================================
// 1. 座標・距離・角度の計算
// ========================================

//座標の有効性を確認
function isValidFamiliarCoordinate(point) {
    return (
        point !== null &&
        point !== undefined &&
        Number.isFinite(point.lat) &&
        Number.isFinite(point.lng) &&
        Math.abs(point.lat) <= 90 &&
        Math.abs(point.lng) <= 180
    );
}


//2地点間の距離を計算
function getFamiliarPathDistance(a, b) {
    const R = 6371000;
    const toRad = deg => deg * Math.PI / 180;

    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);

    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);

    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(lat1) *
        Math.cos(lat2) *
        Math.sin(dLng / 2) ** 2;

    return 2 * R * Math.asin(
        Math.sqrt(Math.min(1, Math.max(0, h)))
    );
}


//始点から終点への方位角を計算
function getFamiliarBearing(start, end) {
    const toRad = deg => deg * Math.PI / 180;

    const lat1 = toRad(start.lat);
    const lat2 = toRad(end.lat);
    const dLng = toRad(end.lng - start.lng);

    const y = Math.sin(dLng) * Math.cos(lat2);

    const x =
        Math.cos(lat1) * Math.sin(lat2) -
        Math.sin(lat1) *
        Math.cos(lat2) *
        Math.cos(dLng);

    return (
        Math.atan2(y, x) * 180 / Math.PI + 360
    ) % 360;
}


//2つの方位角の差を計算
function getFamiliarAngleDifference(a, b) {
    const diff = Math.abs(a - b) % 360;

    return Math.min(diff, 360 - diff);
}


//座標が完全に一致するか確認
function isSameFamiliarPathCoordinate(a, b) {
    return a.lat === b.lat && a.lng === b.lng;
}


// ========================================
// 2. 習熟線分の準備
// ========================================

function prepareFamiliarPathSegments(
    frequentSegments,
    bridgeSegments
) {
    const segments = [];

    let invalidCount = 0;

    const addSegments = (source, type) => {

        source.forEach((segment, index) => {

            if (
                !segment ||
                !isValidFamiliarCoordinate(segment.start) ||
                !isValidFamiliarCoordinate(segment.end)
            ) {
                invalidCount++;
                return;
            }

            const length = getFamiliarPathDistance(
                segment.start,
                segment.end
            );

            if (length <= 0) {
                invalidCount++;
                return;
            }

            segments.push({
                id: `${type}-${index}`,
                type: type,

                start: { ...segment.start },
                end: { ...segment.end },

                length: length,

                originalSegment: {
                    ...segment,
                    start: { ...segment.start },
                    end: { ...segment.end }
                }
            });
        });
    };

    addSegments(frequentSegments, "normal");
    addSegments(bridgeSegments, "bridge");

    return {
        segments,
        invalidCount
    };
}


// ========================================
// 3. 線分の端点を取得
// ========================================

function getFamiliarEndpoints(segments) {
    const endpoints = [];

    for (const segment of segments) {

        endpoints.push({
            id: `${segment.id}:start`,
            segmentId: segment.id,
            side: "start",
            point: segment.start,
            oppositePoint: segment.end
        });

        endpoints.push({
            id: `${segment.id}:end`,
            segmentId: segment.id,
            side: "end",
            point: segment.end,
            oppositePoint: segment.start
        });
    }

    return endpoints;
}


//接続した場合の方向変化を計算
function getConnectionAngle(a, b) {

    const incomingBearing = getFamiliarBearing(
        a.oppositePoint,
        a.point
    );

    const outgoingBearing = getFamiliarBearing(
        b.point,
        b.oppositePoint
    );

    return getFamiliarAngleDifference(
        incomingBearing,
        outgoingBearing
    );
}


// ========================================
// 4. 接続可能な線分を探索
// ========================================

function findFamiliarConnections(
    endpoints,
    config = FAMILIAR_PATH_CONFIG
) {
    const candidates = new Map();

    for (const endpoint of endpoints) {
        candidates.set(endpoint.id, []);
    }

    //異なる線分の端点同士を比較
    for (let i = 0; i < endpoints.length; i++) {

        const a = endpoints[i];

        for (let j = i + 1; j < endpoints.length; j++) {

            const b = endpoints[j];

            //同じ線分同士は接続しない
            if (a.segmentId === b.segmentId) {
                continue;
            }

            const distance = getFamiliarPathDistance(
                a.point,
                b.point
            );

            if (
                distance >
                config.MAX_CONNECTION_DISTANCE_M
            ) {
                continue;
            }

            const angle = Math.max(
                getConnectionAngle(a, b),
                getConnectionAngle(b, a)
            );

            if (
                angle >
                config.MAX_CONNECTION_ANGLE_DEG
            ) {
                continue;
            }

            candidates.get(a.id).push({
                endpointId: b.id,
                distance,
                angle
            });

            candidates.get(b.id).push({
                endpointId: a.id,
                distance,
                angle
            });
        }
    }

    const connections = new Map();

    const selected = new Map();

    let ambiguousEndpointCount = 0;

    const minScoreMargin = config.MIN_SCORE_MARGIN ?? FAMILIAR_PATH_CONFIG.MIN_SCORE_MARGIN;

    //各端店の最適な接続候補を選択
    for (const endpoint of endpoints) {
        const list = candidates.get(endpoint.id);
        if (!list || list.length === 0) {
            continue;
        }

        if (list.length > 1) {
            ambiguousEndpointCount++;
        }

        //距離と角度から評価値を計算
        const ranked = list.map(candidates => ({
            ...candidates,
            score: candidates.distance / (config.MAX_CONNECTION_DISTANCE_M || 1) +
            candidates.angle / (config.MAX_CONNECTION_ANGLE_DEG || 1)
        })).sort((a, b) => a.score - b.score);

        const best = ranked[0];

        //候補が複数ある場合は評価値の差を確認
        if (ranked.length > 1) {
            const margin = ranked[1].score - best.score;

            //明確な差がない場合は接続しない
            if (margin < minScoreMargin) { continue; }
        }

        selected.set(endpoint.id, best);
    }

    //双方からみて最適な場合のみ接続
    for (const [id, candidate] of selected) {
        const reverse = selected.get( candidate.endpointId );
        
        if (reverse && reverse.endpointId === id) {
            connections.set(id, candidate);
        }
    }
    return{ connections, candidates, ambiguousEndpointCount };
}


// ========================================
// 5. 連続経路を生成
// ========================================

function buildFamiliarPaths(
    frequentSegments = appState.frequentSegments,
    bridgeSegments = appState.bridgeSegments,
    config = FAMILIAR_PATH_CONFIG
) {
    const startedAt = performance.now();

    if (
        !Array.isArray(frequentSegments) ||
        !Array.isArray(bridgeSegments)
    ) {
        throw new Error("習熟線分の形式が正しくありません");
    }

    if (
        !Number.isFinite(config.MAX_CONNECTION_DISTANCE_M) ||
        config.MAX_CONNECTION_DISTANCE_M < 0 ||
        !Number.isFinite(config.MAX_CONNECTION_ANGLE_DEG) ||
        config.MAX_CONNECTION_ANGLE_DEG < 0 ||
        config.MAX_CONNECTION_ANGLE_DEG > 180
    ) {
        throw new Error("接続条件が正しくありません");
    }

    const prepared = prepareFamiliarPathSegments(
        frequentSegments,
        bridgeSegments
    );

    const segments = prepared.segments;

    const endpoints = getFamiliarEndpoints(segments);

    const connectionResult = findFamiliarConnections(
        endpoints,
        config
    );

    const connections = connectionResult.connections;

    const segmentMap = new Map(
        segments.map(segment => [segment.id, segment])
    );

    const endpointMap = new Map(
        endpoints.map(endpoint => [endpoint.id, endpoint])
    );

    const visited = new Set();

    const paths = [];


    //1本の連続経路を生成
    function createPath(firstEndpointId) {

        const points = [];
        const orderedSegments = [];
        const gaps = [];

        let currentEndpointId = firstEndpointId;

        let normalCount = 0;
        let bridgeCount = 0;
        let totalLength = 0;
        let totalGapLength = 0;
        let isCycle = false;


        //同じ座標が連続する場合は1地点にまとめる
        function appendPoint(point) {

            const lastPoint = points[points.length - 1];

            if (
                lastPoint &&
                isSameFamiliarPathCoordinate(lastPoint, point)
            ) {
                return points.length - 1;
            }

            points.push({
                lat: point.lat,
                lng: point.lng
            });

            return points.length - 1;
        }


        while (currentEndpointId) {

            const endpoint = endpointMap.get(
                currentEndpointId
            );

            if (!endpoint) {
                break;
            }

            const segment = segmentMap.get(
                endpoint.segmentId
            );

            if (!segment || visited.has(segment.id)) {
                break;
            }

            visited.add(segment.id);

            const reversed = endpoint.side === "end";

            const start = reversed
                ? segment.end
                : segment.start;

            const end = reversed
                ? segment.start
                : segment.end;

            const startPointIndex = appendPoint(start);
            const endPointIndex = appendPoint(end);

            orderedSegments.push({
                segmentId: segment.id,
                type: segment.type,
                reversed: reversed,
                startPointIndex: startPointIndex,
                endPointIndex: endPointIndex,
                length: segment.length,
                originalSegment: segment.originalSegment
            });

            totalLength += segment.length;

            if (segment.type === "normal") {
                normalCount++;
            } else {
                bridgeCount++;
            }

            const exitSide = reversed ? "start" : "end";

            const exitEndpointId =
                `${segment.id}:${exitSide}`;

            const nextConnection = connections.get(
                exitEndpointId
            );

            if (!nextConnection) {
                break;
            }

            const nextEndpoint = endpointMap.get(
                nextConnection.endpointId
            );

            if (!nextEndpoint) {
                break;
            }

            //使用済みの線分には戻らない
            if (visited.has(nextEndpoint.segmentId)) {

                isCycle =
                    nextConnection.endpointId ===
                    firstEndpointId;

                break;
            }

            //線分間に隙間がある場合は記録する
            if (nextConnection.distance > 0) {

                gaps.push({
                    fromSegmentId: segment.id,
                    toSegmentId: nextEndpoint.segmentId,
                    start: { ...end },
                    end: { ...nextEndpoint.point },
                    distance: nextConnection.distance,
                    angle: nextConnection.angle
                });

                totalGapLength += nextConnection.distance;
            }

            currentEndpointId =
                nextConnection.endpointId;
        }


        if (orderedSegments.length === 0) {
            return;
        }

        paths.push({
            pathId: `familiar-path-${paths.length + 1}`,

            points: points,
            segments: orderedSegments,
            gaps: gaps,

            pointCount: points.length,
            segmentCount: orderedSegments.length,

            normalCount: normalCount,
            bridgeCount: bridgeCount,

            length: totalLength,
            gapLength: totalGapLength,

            totalLength: totalLength + totalGapLength,

            isCycle: isCycle
        });
    }


    //接続されていない端点から経路を生成
    for (const endpoint of endpoints) {

        if (visited.has(endpoint.segmentId)) {
            continue;
        }

        if (!connections.has(endpoint.id)) {
            createPath(endpoint.id);
        }
    }


    //残っている環状経路などを処理
    for (const segment of segments) {

        if (!visited.has(segment.id)) {
            createPath(`${segment.id}:start`);
        }
    }


    // ========================================
    // 6. 生成結果の集計
    // ========================================

    const summary = {
        inputNormalCount: frequentSegments.length,
        inputBridgeCount: bridgeSegments.length,

        inputSegmentCount:
            frequentSegments.length +
            bridgeSegments.length,

        validSegmentCount: segments.length,
        invalidSegmentCount: prepared.invalidCount,

        endpointCount: endpoints.length,

        connectionCount: connections.size / 2,

        ambiguousEndpointCount:
            connectionResult.ambiguousEndpointCount,

        pathCount: paths.length,

        singleSegmentPathCount:
            paths.filter(p => p.segmentCount === 1).length,

        multiSegmentPathCount:
            paths.filter(p => p.segmentCount > 1).length,

        cyclePathCount:
            paths.filter(p => p.isCycle).length,

        usedSegmentCount: visited.size,

        unusedSegmentCount:
            segments.length - visited.size,

        totalPointCount:
            paths.reduce((sum, p) => sum + p.pointCount, 0),

        maxPathSegmentCount:
            paths.reduce(
                (max, p) => Math.max(max, p.segmentCount),
                0
            ),

        maxPathPointCount:
            paths.reduce(
                (max, p) => Math.max(max, p.pointCount),
                0
            ),

        totalGapCount:
            paths.reduce((sum, p) => sum + p.gaps.length, 0),

        totalGapLength:
            paths.reduce((sum, p) => sum + p.gapLength, 0),

        elapsedMs: performance.now() - startedAt
    };

    return {
        paths,
        summary
    };
}
