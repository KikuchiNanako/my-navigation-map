//GPX判定の安定化
let stableOutside = null;
let outsideCount = 0;
let insideCount = 0;

const REQUIRED_CONSECUTIVE = 3;

function resetStableRouteStatus(initialIsOutside = null) {
    stableOutside = initialIsOutside;
    outsideCount = 0;
    insideCount = 0;
}
function getStableRouteStatus(isOutside) {
    if (stableOutside === null) {
        stableOutside = isOutside;
        return stableOutside;
    }

    if (isOutside) {
        outsideCount++;
        insideCount = 0;

        if (outsideCount >= REQUIRED_CONSECUTIVE) {
            stableOutside = true;
        }
    } else {
        insideCount++;
        outsideCount = 0;

        if (insideCount >= REQUIRED_CONSECUTIVE) {
            stableOutside = false;
        }
    }
    return stableOutside;
}

function calculateFrequentSegments () {
    const points = appState.allPoints;
    
    if (!points || points.length === 0) {
        appState.frequentSegments = [];
        appState.frequentPoints = [];
        appState.bridgeSegments = [];
        return;
    }

    const segmentCountMap = new Map();
    const trackGroups = new Map();

    //直近１か月の期間を設定
    const now = new Date();
    const oneMonthAgo = new Date(now);
    oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);

    const recentStartMs = oneMonthAgo.getTime();
    const nowMs = now.getTime();
    
    //10分以上の記録の余白は別の移動区間として扱う
    const MAX_TIME_GAP_MS = 10 * 60 * 1000;
    
    //走行IDがない古いデータも保持する
    const legacyPoints = [];

    //データを走行IDごとに分類
    for (const p of points) {
        const timeMs = new Date(p.time).getTime();

        if (
            !Number.isFinite(timeMs) || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)
        ) {
            continue;
        }

        const point = {
            lat: p.lat,
            lon: p.lon,
            timeMs,
            gpxSegmentId: p.gpxSegmentId ?? null,
            gpxSegmentIndex: p.gpxSegmentIndex ?? null,
            gpxPointIndex: p.gpxPointIndex ?? null
        };

        if (p.trackId) {
            if (!trackGroups.has(p.trackId)) {
                trackGroups.set(p.trackId, []);
            }

            trackGroups.get(p.trackId).push(point);
        } else {
            legacyPoints.push(point);
        }
    }

    //古いデータを連続した移動ごとに分割する
    legacyPoints.sort((a, b) => a.timeMs - b.timeMs);
    let legacyGroup = [];
    let legacyIndex = 0;

    for (const point of legacyPoints) {
        if (legacyGroup.length > 0) {
            const prev = legacyGroup[legacyGroup.length - 1];
            const timeDiff = point.timeMs - prev.timeMs;

            if (timeDiff > MAX_TIME_GAP_MS) {
                trackGroups.set(
                    `legacy-${legacyIndex++}`,
                    legacyGroup
                );
                legacyGroup = [];
            }
        }
        legacyGroup.push(point);
    }

    if (legacyGroup.length > 0) {
            trackGroups.set(
                `legacy-${legacyIndex++}`,
                legacyGroup
            );
    }

    const uniqueTrackGroups = new Map();
    const seenSignatures = new Set();
    let skippedDuplicates = 0;

    for (const [trackId, trackPoints] of trackGroups) {
        if ( trackPoints.length === 0) continue;

        const sorted = [...trackPoints].sort((a, b) => a.timeMs - b.timeMs);

        const first = sorted[0];
        const last = sorted[sorted.length - 1];

        const signature = [
            sorted.length,
            first.timeMs,
            last.timeMs,
            first.lat.toFixed(5),
            first.lon.toFixed(5),
            last.lat.toFixed(5),
            last.lon.toFixed(5)
        ].join("|");

        if(seenSignatures.has(signature)) {
            skippedDuplicates++;
            continue;
        }
        seenSignatures.add(signature);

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
        if (hasGpxOrder) {
            const orderdPoints = [...trackPoints].sort((a, b) => 
                a.gpxSegmentIndex - b.gpxSegmentIndex ||
                a.gpxPointIndex - b.gpxPointIndex
            );
            uniqueTrackGroups.set(trackId, orderdPoints);
        } else {
            uniqueTrackGroups.set(trackId, sorted);
        }
    }
    logMessage(`分析から除外した重複走行：${skippedDuplicates}`);

    //===円方式による習熟地点の分析===
    appState.frequentPoints = calculateFrequentPoints( uniqueTrackGroups );

    logMessage(`円方式の習熟地点：${appState.frequentPoints.length}`);

    //====走行ごとに区間を分析====
    //位置は２０ｍメッシュ、方向は３０度単位で分類する
    const GRID_SIZE_M = 20;
    const DIRECTION_STEP_DEG = 30;
    const SAMPLE_INTERVAL_M = 10;
    const MIN_SEGMENT_M = 5;
    const MAX_SEGMENT_M = 200;

    //方向推定に使う前後の距離
    const MAX_NEIGHBOR_M = 45;
    const MAX_TURN_DEG = 35;

    //経度の距離感さんは分析対象の代表経度を使用
    const referenceLat = points[0].lat;
    const lonScale = 111320 * Math.cos(referenceLat * Math.PI / 180);

    //メートル座標に変換
    const toXY = (lat, lon) => ({
        x: lon * lonScale,
        y: lat * 111320
    });

    const toLatLng = (x, y) => ({
        lat: y / 111320,
        lng: x / lonScale
    });

    //線分の方向を０～１８０度に正規化
    //逆方向の走行も同じ方向として扱う
    const getDirectionBin = (dx, dy) => {
        let deg = Math.atan2(dy, dx) * 180 / Math.PI;
        deg = ((deg % 180) + 180) % 180;

        return Math.min(5, Math.floor(deg / DIRECTION_STEP_DEG));
    };

    const vectorAngle = (ax, ay, bx, by) => {
        const la = Math.hypot(ax, ay);
        const lb = Math.hypot(bx, by);
        
        if (la < 0.001 || lb < 0.001) return 180;

        const cosine = Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)));

        return Math.acos(cosine) * 180 / Math.PI;
    };

    //GPX地点同士を接続できるか判定
    const canConnectGpxPoints = (prev, curr) => {
        //異なるGPX連続区間は接続しない
        if (prev.gpxSegmentId !== curr.gpxSegmentId) {
            return false;
        }

        const prevPointIndex = prev.gpxPointIndex ?? null;
        const currPointIndex = curr.gpxPointIndex ?? null;

        //地点番号を持たない既存データは従来通り
        if (
            prevPointIndex === null &&
            currPointIndex === null
        ) {
            return true;
        }

        //元の地点番号が連続している場合のみ接続
        return (
            Number.isInteger(prevPointIndex) &&
            Number.isInteger(currPointIndex) &&
            prevPointIndex >= 1 &&
            currPointIndex >= 1 &&
            currPointIndex === prevPointIndex + 1
        );
    }


    let smoothedDirectionCount = 0;
    let originalDirectionCount = 0;

    for (const trackPoints of uniqueTrackGroups.values()) {
        const visitedSegments = new Set();
        const visitedRecentSegments = new Set();
        const visitedMonthlySegments = new Set();

        const xyPoints = trackPoints.map(p => 
            toXY(p.lat, p.lon)
        );

        for (let i = 1; i < trackPoints.length; i++) {
            const p1 = trackPoints[i - 1];
            const p2 = trackPoints[i];

            if (!canConnectGpxPoints(p1, p2)) {
                continue;
            }

            const timeDiff = p2.timeMs - p1.timeMs;

            if (timeDiff <= 0 || timeDiff > MAX_TIME_GAP_MS) {
                continue;
            }

            const distance = getDistanceMeters(
                p1.lat, p1.lon, p2.lat, p2.lon
            );

            if (distance < MIN_SEGMENT_M || distance > MAX_SEGMENT_M) {
                continue;
            }

            const xy1 = xyPoints[i - 1];
            const xy2 = xyPoints[i];

            const dx = xy2.x - xy1.x;
            const dy = xy2.y - xy1.y;
            const vectorLength = Math.hypot(dx, dy);

            if (vectorLength < 0.01) continue;

            let directionX = dx;
            let directionY = dy;
            let usedSmoothing = false;

            //前後の地点を探す
            if (i >= 2 && i + 1 < trackPoints.length) {
                const prev = xyPoints[i - 2];
                const next = xyPoints[i + 1];

                const prevTimeGap = p1.timeMs - trackPoints[i - 2].timeMs;

                const nextTimeGap = trackPoints[i + 1].timeMs - p2.timeMs;

                const prevDx = xy1.x - prev.x;
                const prevDy = xy1.y - prev.y;
                const nextDx = next.x - xy2.x;
                const nextDy = next.y - xy2.y;

                const prevDist = Math.hypot(prevDx, prevDy);
                const nextDist = Math.hypot(nextDx, nextDy);

                const validNeighbors = 
                    canConnectGpxPoints(trackPoints[i - 2], p1) &&
                    canConnectGpxPoints(p2, trackPoints[i + 1]) &&
                    prevTimeGap > 0 &&
                    nextTimeGap > 0 &&
                    prevTimeGap <= MAX_TIME_GAP_MS && 
                    nextTimeGap <= MAX_TIME_GAP_MS &&
                    prevDist >= MIN_SEGMENT_M &&
                    nextDist >= MIN_SEGMENT_M &&
                    prevDist <= MAX_NEIGHBOR_M &&
                    nextDist <= MAX_NEIGHBOR_M &&
                    distance <= MAX_NEIGHBOR_M;
                
                if (validNeighbors) {
                    const angleBefore = vectorAngle(
                        prevDx, prevDy, dx,dy
                    );

                    const angleAfter = vectorAngle(
                        dx, dy, nextDx, nextDy
                    );

                    //交差点などの急な方向転換では平滑化しない
                    if (angleBefore <= MAX_TURN_DEG && angleAfter <= MAX_TURN_DEG) {
                        const smoothDx = next.x - prev.x;
                        const smoothDy = next.y - prev.y;

                        if (Math.hypot(smoothDx, smoothDy) > 0.001) {
                            directionX = smoothDx;
                            directionY = smoothDy;
                            usedSmoothing = true;
                        }
                    }
                }
            }
            if (usedSmoothing) {
                smoothedDirectionCount++;
            } else { 
                originalDirectionCount++;
            }

            const directionLength = Math.hypot(directionX, directionY);
            const ux = directionX / directionLength;
            const uy = directionY / directionLength;

            const directionBin = getDirectionBin(directionX, directionY);

            //GPS線分を約１０ｍ感覚でサンプリング
            const sampleCount = Math.max(1, Math.ceil(distance / SAMPLE_INTERVAL_M));

            const timestamp = p2.timeMs;
            if (timestamp > nowMs) continue;

            const date = new Date(timestamp);
            const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

            for (let j = 0; j < sampleCount; j++) {
                const t = (j + 0.5) / sampleCount;

                const x = xy1.x + dx * t;
                const y = xy1.y + dy * t;

                const gridX = Math.floor(x / GRID_SIZE_M);
                const gridY = Math.floor(y / GRID_SIZE_M);

                const segmentKey = `${gridX},${gridY},${directionBin}`;

                let segment = segmentCountMap.get(segmentKey);

                if (!segment) {
                    segment = {
                        start: toLatLng(x - ux * 10, y - uy * 10),
                        end: toLatLng(x + ux * 10, y + uy * 10),
                        count: 0,
                        recentCount: 0,
                        monthlyCounts: {},
                        sumX: 0, 
                        sumY: 0,
                        sumUx: 0,
                        sumUy: 0,
                        sampleTotal: 0
                    };
                    segmentCountMap.set(segmentKey, segment);
                }

                //方向を１８０度の範囲に揃えて平均する
                const alignedUx = ux < 0 || (ux === 0 && uy < 0) ? -ux : ux;
                const alignedUy = ux < 0 || (ux === 0 && uy < 0) ? -uy : uy;

                segment.sumX += x;
                segment.sumY += y;
                segment.sumUx += alignedUx;
                segment.sumUy += alignedUy;
                segment.sampleTotal++;

                if (!visitedSegments.has(segmentKey)) {
                    segment.count++;
                    visitedSegments.add(segmentKey);
                }

                if (timestamp >= recentStartMs && !visitedRecentSegments.has(segmentKey)) {
                    segment.recentCount++;
                    visitedRecentSegments.add(segmentKey);
                }

                const monthSegmentKey = `${monthKey}|${segmentKey}`;

                if (!visitedMonthlySegments.has(monthSegmentKey)) {
                    segment.monthlyCounts[monthKey]  = (segment.monthlyCounts[monthKey] || 0) + 1;
                    visitedMonthlySegments.add(monthSegmentKey);
                } 
            }
        }
    }

    //======================================
    //代表線分の位置と方向を平均化
    //======================================
    for (const segment of segmentCountMap.values()) {
        const n = segment.sampleTotal;

        if (!n) continue;

        const centerX = segment.sumX / n;
        const centerY = segment.sumY / n;

        const avgUx = segment.sumUx / n;
        const avgUy = segment.sumUy / n;

        const len = Math.hypot(avgUx, avgUy);

        if (len > 0.001) {
            const ux = avgUx / len;
            const uy = avgUy / len;

            segment.start = toLatLng(
                centerX - ux * 10,
                centerY - uy * 10
            );

            segment.end = toLatLng(
                centerX + ux * 10,
                centerY + uy * 10
            );
        }

        //集計用の一次データを削除
        delete segment.sumX;
        delete segment.sumY;
        delete segment.sumUx;
        delete segment.sumUy;
        delete segment.sampleTotal;
    }
    
    logMessage(`前後地点による方向補正:${smoothedDirectionCount}区間`);
    logMessage(`元の方向を使用:${originalDirectionCount}区間`);

    //習熟区間の抽出
    const MIN_VISITS =5;

    const allSegments = Array.from(segmentCountMap.values());

    appState.frequentSegments = allSegments.filter(segment => segment.count >= MIN_VISITS);

    //円方式で習熟している短い途切れだけを補完する
    //元の習熟線分は変更しない
    appState.bridgeSegments = buildFamiliarBridges(
        appState.frequentSegments,
        appState.frequentPoints
    );

    logMessage(`[v3保存確認]補完：${appState.bridgeSegments.length}`);

    //分析結果のログ
    const maxCount = Math.max(0, ...allSegments.map(s => s.count));

    const maxRecentCount = Math.max(0, ...allSegments.map(s => s.recentCount));

    const countDistribution = {
        once: allSegments.filter(s => s.count === 1).length,
        twice: allSegments.filter(s => s.count === 2).length,
        threeOrMore: allSegments.filter(s => s.count >= 3).length,
        fiveOrMore: allSegments.filter(s => s.count >= 5).length
    };

    logMessage(`区間の最大通過回数：${maxCount}`);
    logMessage(`直近１か月の最大通過回数：${maxRecentCount}`);
    logMessage(`区間の通過回数分布：${JSON.stringify(countDistribution)}`);

    logMessage(`よく通る区間： ${appState.frequentSegments.length}`);
    logMessage(
        `分析結果：全${points.length}地点、` +
        `${trackGroups.size}移動グループ、` +
        `${segmentCountMap.size}種類の区間`
    );
    logMessage(`重複している可能性がある走行グループ：${skippedDuplicates}`);
}

/**
 * 通常の習熟線分と円方式による補完線分を統合する
 * 補完線分はinferred:trueで区別する
 */
function getEffectiveFamiliarSegments() {
    return [
        ...(appState.frequentSegments || []),
        ...(appState.bridgeSegments || [])
    ];
}


/**
  * 現在地が経路外か判定
  * @param {number} currentLat
  * @param {number} currentLon
  * @returns {boolean} 経路外か
  */
function isOutsideRoute(currentLat, currentLon) {
    //通常線分と補完線分を取得
    const segments = getEffectiveFamiliarSegments();

    if (segments.length === 0) {
        return true;
    }

    let minDist = Infinity;

    for (const segment of segments) {
        const dist = getDistanceToSegmentMeters(currentLat, currentLon, segment.start.lat, segment.start.lng,segment.end.lat, segment.end.lng);
        if (dist < minDist) {
            minDist = dist;
        }
    }
    return minDist > THRESHOLD_M;
}

/**
 * ルートと過去の走行履歴の一致率を計算する
 * @param {object} route Google Mapsの経路データ
 * @return {number} 一致率（０～１００）
 */
function calculateRouteFamiliarity(route) {
    const segments = getEffectiveFamiliarSegments();

    if(!route || !route.legs || !segments || segments.length === 0) {
        return 0;
    }

    const SAMPLE_INTERVAL_M = 10;
    const MATCH_THRESHOLD_M = 30;

    let totalDistance = 0;
    let familiarDistance = 0;

    for (const leg of route.legs) {
        for (const step of leg.steps) {
            const path = step.path || [];

            for (let i = 1; i < path.length; i++) {
                const p1 = toLatLngObj(path[i - 1]);
                const p2 = toLatLngObj(path[i]);

                if (!p1 || !p2) continue;

                const distance = getDistanceMeters(p1.lat, p1.lng, p2.lat, p2.lng);

                if(distance <= 0) continue;

                const sampleCount = Math.ceil( distance / SAMPLE_INTERVAL_M );

                const sampleDistance = distance / sampleCount;

                for (let j = 0; j < sampleCount; j++) {
                    const t = (j + 0.5) / sampleCount;

                    const lat = p1.lat + (p2.lat - p1.lat) * t;
                    const lng = p1.lng + (p2.lng - p1.lng) * t;

                    totalDistance += sampleDistance;

                    const isFamiliar = segments.some(segment => {
                        const dist = getDistanceToSegmentMeters(lat, lng, segment.start.lat, segment.start.lng, segment.end.lat, segment.end.lng );

                        return dist <= MATCH_THRESHOLD_M;
                    });

                    if (isFamiliar) {
                        familiarDistance += sampleDistance;
                    }
                } 
            }
        }
    }
    if (totalDistance === 0) return 0;

    return Math.round(
        (familiarDistance / totalDistance) * 100
    );
}

/**
 * 円方式で習熟地点を判定する
 * 同じ走行で同じメッシュを通っても1回として数える
 */
function calculateFrequentPoints(trackGroups) {
    const GRID_SIZE_M = 20;
    const MIN_VISITS = 3;

    const gridMap = new Map();

    for (const trackPoints of trackGroups.values()) {
        const visitedCells = new Set();

        for (const point of trackPoints) {
            const lat = point.lat;
            const lon = point.lon;

            const latGrid = Math.floor(
                (lat * 111320) / GRID_SIZE_M
            );

            const lonGrid = Math.floor(
                (lon * 111320 * Math.cos(lat * Math.PI / 180)) / GRID_SIZE_M
            );

            const key = `${latGrid}, ${lonGrid}`;

            if (visitedCells.has(key)) continue;

            visitedCells.add(key);

            if (!gridMap.has(key)) {
                gridMap.set(key, { lat,lng: lon, count: 0});
            }
            gridMap.get(key).count++;
        }
    }
    return Array.from(gridMap.values()).filter(point => point.count >= MIN_VISITS);
}

/**
 * 円方式と線分方式を組み合わせて、
 * 短い途切れを習熟区間として補完する
 */
function buildFamiliarBridges(segments, frequentPoints) {
    //補完条件
    const MAX_GAP_M = 130;
    const MIN_GAP_M = 5;
    const MAX_ANGLE_DEG = 25;
    const MAX_LATERAL_M = 7;
    const CIRCLE_RADIUS_M = 100;
    const CELL_SIZE_M = Math.max(MAX_GAP_M, CIRCLE_RADIUS_M);

    const bridges = [];

    if (!segments?.length || !frequentPoints?.length) {
        return bridges;
    }

    const refLat = segments[0].start.lat;
    const lonScale = 111320 * Math.cos(refLat * Math.PI / 180);

    const toXY = p => ({
        x: p.lng * lonScale,
        y: p.lat * 111320
    });

    const cellKey = (x, y) =>  `${Math.floor(x / CELL_SIZE_M)},${Math.floor(y / CELL_SIZE_M)}`;

    const subtract = (a, b) => ({
        x: a.x - b.x,
        y: a.y - b.y
    });

    const length = v => Math.hypot(v.x, v.y);

    const angle = (a, b) => {
        const la = length(a);
        const lb = length(b);

        if (la < 1 || lb < 1) return 180;

        const cosine = Math.max(-1, Math.min(
            1,
            (a.x * b.x + a.y * b.y) / (la * lb)
        ));
        return Math.acos(cosine) * 180 / Math.PI;
    };

    const lateralDistance = (a, b) => {
        const lb = length(b);
        if (lb < 1) return Infinity;

        return Math.abs(
            a.x * b.y - a.y * b.x
        ) / lb;
    };

    //円方式の習熟地点を空間メッシュに登録
    const circleIndex = new Map();

    for (const point of frequentPoints) {
        const xy = toXY(point);
        const key = cellKey(xy.x, xy.y);

        if (!circleIndex.has(key)) {
            circleIndex.set(key, []);
        }

        circleIndex.get(key).push(xy);
    }

    //指定位置が円方式の習熟範囲内か
    function insideFamiliarCircle(x, y) {
        const cx = Math.floor(x / CELL_SIZE_M);
        const cy = Math.floor(y / CELL_SIZE_M);
        
        for (let ix = cx - 1; ix <= cx + 1; ix++) {
            for (let iy = cy - 1; iy <= cy + 1; iy++) {
                const nearby = circleIndex.get(`${ix},${iy}`) || [];
                for (const p of nearby) {
                    if (Math.hypot(p.x - x, p.y - y) <= CIRCLE_RADIUS_M) {
                        return true;
                    }
                }
            }   
        }

        return false;
    }

    //各線分の両端を取得
    const ends = [];
    const endIndex = new Map();

    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];

        for (const [side, point, inner] of [
            ["start", segment.start, segment.end],
            ["end", segment.end, segment.start]
        ]) {
            const endpoint = {
                id: ends.length,
                segmentIndex: i,
                side,
                point, 
                xy: toXY(point),
                innerXY: toXY(inner)
            };

            ends.push(endpoint);

            const key = cellKey(endpoint.xy.x, endpoint.xy.y);

            if (!endIndex.has(key)) {
                endIndex.set(key, []);
            }

            endIndex.get(key).push(endpoint);
        }
    }

    //通常線分でカバーされていない隙間の長さを取得
    function getUncoveredGapLength(a, b, ab, gap) {
        const cx = Math.floor((a.xy.x + b.xy.x) / 2 / CELL_SIZE_M);
        const cy = Math.floor((a.xy.y + b.xy.y) / 2 / CELL_SIZE_M);

        const checked = new Set();
        const intervals = [];

        for (let ix = cx - 1; ix <= cx + 1; ix++) {
            for (let iy = cy - 1; iy <= cy + 1; iy++) {
                const nearby = endIndex.get(`${ix},${iy}`) || [];

                for (const other of nearby) {
                    //補完対象の両端と確認済みの線分は除外
                    if (
                        other.segmentIndex === a.segmentIndex ||
                        other.segmentIndex === b.segmentIndex ||
                        checked.has(other.segmentIndex)
                    ) continue;

                    checked.add(other.segmentIndex);

                    //方向の確認
                    const v = subtract(other.innerXY, other.xy);
                    const diff = angle(ab, v);

                    if (Math.min(diff, 180 - diff) > MAX_ANGLE_DEG) {
                        continue;
                    }

                    const p = subtract(other.xy, a.xy);
                    const q = subtract(other.innerXY, a.xy);
                    
                    //横方向のズレを確認
                    if (Math.max(
                        lateralDistance(p, ab),
                        lateralDistance(q, ab)
                    ) > MAX_LATERAL_M) continue;
                    
                    //重複する範囲を取得
                    const t1 = (p.x * ab.x + p.y * ab.y) / gap;
                    const t2 = (q.x * ab.x + q.y * ab.y) / gap;

                    const start = Math.max(0, Math.min(t1, t2));
                    const end = Math.min(gap, Math.max(t1, t2));

                    if (end > start) {
                        intervals.push([start, end]);
                    }
                }
            }
        }

        //重複する範囲をまとめる
        intervals.sort((a, b) => a[0] - b[0]);

        let covered = 0;
        let lastEnd = 0;

        for (const [start, end] of intervals) {
            if (end > lastEnd) {
                covered += end - Math.max(start, lastEnd);
                lastEnd = end;
            }
        }
        return Math.max(0, gap - covered);
    }

    const candidates = [];

    //近くの端点だけを比較
    for (const a of ends) {
        const cx = Math.floor(a.xy.x / CELL_SIZE_M);
        const cy = Math.floor(a.xy.y / CELL_SIZE_M);

        for (let ix = cx - 1; ix <= cx + 1; ix++) {
            for (let iy = cy - 1; iy <= cy + 1; iy++) {
                const nearby = endIndex.get(`${ix},${iy}`) || [];

                for (const b of nearby) {
                    if (b.id <= a.id) continue;

                    if (a.segmentIndex === b.segmentIndex) {
                        continue;
                    }

                    const ab = subtract(b.xy, a.xy);
                    const gap = length(ab);

                    if (gap <MIN_GAP_M || gap > MAX_GAP_M) { continue; }

                    //a側から隙間へ進む方向
                    const directionA = subtract(a.xy, a.innerXY);

                    //隙間からｂ側へ進む方向
                    const directionB = subtract(b.innerXY, b.xy);

                    //接続方向を確認
                    if (angle(directionA, ab) > MAX_ANGLE_DEG || angle(directionB, ab) > MAX_ANGLE_DEG) {
                        continue;
                    }

                    //横方向のずれを確認
                    if ( 
                        lateralDistance(ab, directionA) > MAX_LATERAL_M || 
                        lateralDistance(ab, directionB) > MAX_LATERAL_M) {
                        continue;
                    }

                    //通常線分でカバーされていない距離を確認
                    const uncoveredGap = getUncoveredGapLength(a, b, ab, gap);

                    if (uncoveredGap < Math.max(MIN_GAP_M, gap * 0.5)) {
                        continue;
                    }

                    //隙間全体が円方式の習熟範囲内か
                    const sampleCount = Math.max(
                        2, Math.ceil(gap / 5)
                    );

                    let covered = true;

                    for (let k = 0; k <= sampleCount; k++) {
                        const t = k / sampleCount;

                        const x = a.xy.x + ab.x * t;
                        const y = a.xy.y + ab.y * t;

                        if (!insideFamiliarCircle(x, y)) {
                            covered = false;
                            break;
                        }
                    }

                    if (!covered) continue;

                    candidates.push({ a, b, gap });
                }
            }
        }
    }

    //距離が近い候補を優先
    candidates.sort((a, b) => a.gap - b.gap);

    const usedEnds = new Set();

    for (const candidate of candidates) {
        const { a, b } = candidate;

        if (usedEnds.has(a.id) || usedEnds.has(b.id)) { continue; }

        usedEnds.add(a.id);
        usedEnds.add(b.id);

        bridges.push({
            start: {...a.point},
            end:{...b.point},
            count: 0,
            recentCount: 0,
            monthlyCounts: {},
            inferred: true,
            sourceEndpoints: {
                start: {
                    segmentIndex: a.segmentIndex,
                    side: a.side
                },
                end: {
                    segmentIndex: b.segmentIndex,
                    side: b.side
                }
            }
        });
    }
    return bridges;
}