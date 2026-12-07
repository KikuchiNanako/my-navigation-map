
/**
 * familiar-road-matcher.js
 *
 * 算出済みの習熟経路をRoads APIで補正する。
 *
 * GPSデータや元の習熟経路は変更しない。
 * 地図への描画やDBへの保存は行わない。
 */


const FAMILIAR_MATCHING_CONFIG = Object.freeze({

    //サーバー側APIの送信座標数上限
    MAX_POINTS_PER_REQUEST: 50,

    //API通信のタイムアウト
    REQUEST_TIMEOUT_MS: 15000,

    //連続する補正座標間の最大距離
    MAX_SNAPPED_POINT_GAP_M: 100,

    //分割経路の接続部分の許容距離
    MAX_BATCH_JOIN_GAP_M: 10,

    //補正前後の始点・終点の最大移動距離
    MAX_ENDPOINT_SHIFT_M: 30,

    //補正前後の経路距離の許容比率
    MIN_LENGTH_RATIO: 0.5,
    MAX_LENGTH_RATIO: 2.0,

    //明示的な指定がない場合の通信上限
    DEFAULT_MAX_REQUESTS: 5

});


// ========================================
// 1. 座標列の基本処理
// ========================================

//連続する完全一致座標を除去
function cleanFamiliarMatchingPoints(points) {

    if (
        !Array.isArray(points) ||
        !points.every(isValidFamiliarCoordinate)
    ) {
        throw new Error("座標列が正しくありません");
    }

    const cleaned = [];

    for (const point of points) {

        const last = cleaned[cleaned.length - 1];

        if (
            last &&
            isSameFamiliarPathCoordinate(last, point)
        ) {
            continue;
        }

        cleaned.push({
            lat: point.lat,
            lng: point.lng
        });
    }

    return cleaned;
}


//座標列の合計距離を計算
function getFamiliarMatchingLength(points) {

    let length = 0;

    for (let i = 1; i < points.length; i++) {

        length += getFamiliarPathDistance(
            points[i - 1],
            points[i]
        );
    }

    return length;
}


//連続する座標間の最大距離を取得
function getFamiliarMatchingMaxGap(points) {

    let maxGap = 0;

    for (let i = 1; i < points.length; i++) {

        const distance = getFamiliarPathDistance(
            points[i - 1],
            points[i]
        );

        maxGap = Math.max(maxGap, distance);
    }

    return maxGap;
}


// ========================================
// 2. API送信用の経路分割
// ========================================

function splitFamiliarMatchingPoints(
    points,
    maxPoints = FAMILIAR_MATCHING_CONFIG
        .MAX_POINTS_PER_REQUEST
) {

    if (
        !Number.isInteger(maxPoints) ||
        maxPoints < 2 ||
        maxPoints > 50
    ) {
        throw new Error("分割座標数が正しくありません");
    }

    const cleaned =
        cleanFamiliarMatchingPoints(points);

    if (cleaned.length < 2) {
        throw new Error("有効な座標が2地点未満です");
    }

    const batches = [];

    let startIndex = 0;

    while (startIndex < cleaned.length - 1) {

        const endIndex = Math.min(
            startIndex + maxPoints,
            cleaned.length
        );

        batches.push(
            cleaned.slice(startIndex, endIndex)
        );

        if (endIndex === cleaned.length) {
            break;
        }

        //前後の経路で1地点を共有する
        startIndex = endIndex - 1;
    }

    return batches;
}


// ========================================
// 3. Roads APIへの送信
// ========================================

async function requestFamiliarRoadMatching(
    points
) {

    const cleaned =
        cleanFamiliarMatchingPoints(points);

    if (
        cleaned.length < 2 ||
        cleaned.length >
        FAMILIAR_MATCHING_CONFIG.MAX_POINTS_PER_REQUEST
    ) {
        throw new Error("API送信座標数が不正です");
    }

    const controller = new AbortController();

    const timeoutId = setTimeout(
        () => controller.abort(),

        FAMILIAR_MATCHING_CONFIG.REQUEST_TIMEOUT_MS
    );

    try {

        const response = await fetch(
            "/api/snap-roads",
            {
                method: "POST",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify({
                    points: cleaned
                }),

                signal: controller.signal
            }
        );

        if (!response.ok) {

            throw new Error(
                `Roads API通信エラー: HTTP ${response.status}`
            );
        }

        const data = await response.json();

        const snappedPoints =
            cleanFamiliarMatchingPoints(data.points);

        if (snappedPoints.length < 2) {

            throw new Error(
                "補正後の有効な座標が2地点未満です"
            );
        }

        return snappedPoints;

    } catch (error) {

        if (error.name === "AbortError") {

            throw new Error(
                "Roads API通信がタイムアウトしました"
            );
        }

        throw error;

    } finally {

        clearTimeout(timeoutId);
    }
}


// ========================================
// 4. 補正結果の検証
// ========================================

function validateFamiliarMatchingResult(
    inputPoints,
    snappedPoints
) {

    const config = FAMILIAR_MATCHING_CONFIG;

    const before =
        cleanFamiliarMatchingPoints(inputPoints);

    const after =
        cleanFamiliarMatchingPoints(snappedPoints);

    if (
        before.length < 2 ||
        after.length < 2
    ) {

        return {
            valid: false,
            reasons: ["有効な座標数が不足しています"]
        };
    }

    const beforeLength =
        getFamiliarMatchingLength(before);

    const afterLength =
        getFamiliarMatchingLength(after);

    const maxGap =
        getFamiliarMatchingMaxGap(after);

    const startShift =
        getFamiliarPathDistance(
            before[0],
            after[0]
        );

    const endShift =
        getFamiliarPathDistance(
            before[before.length - 1],
            after[after.length - 1]
        );

    const lengthRatio =
        beforeLength > 0
            ? afterLength / beforeLength
            : 0;

    const reasons = [];

    if (
        maxGap >
        config.MAX_SNAPPED_POINT_GAP_M
    ) {

        reasons.push(
            "補正座標間の距離が大きすぎます"
        );
    }

    if (
        startShift >
        config.MAX_ENDPOINT_SHIFT_M
    ) {

        reasons.push(
            "始点の移動距離が大きすぎます"
        );
    }

    if (
        endShift >
        config.MAX_ENDPOINT_SHIFT_M
    ) {

        reasons.push(
            "終点の移動距離が大きすぎます"
        );
    }

    if (
        lengthRatio < config.MIN_LENGTH_RATIO ||
        lengthRatio > config.MAX_LENGTH_RATIO
    ) {

        reasons.push(
            "補正前後の経路距離の差が大きすぎます"
        );
    }

    return {
        valid: reasons.length === 0,
        reasons,

        beforeLength,
        afterLength,
        lengthRatio,

        maxGap,
        startShift,
        endShift,

        inputPointCount: before.length,
        snappedPointCount: after.length
    };
}


// ========================================
// 5. 分割された補正経路を結合
// ========================================

function mergeFamiliarMatchingBatches(
    matchedBatches
) {

    const merged = [];

    for (const batch of matchedBatches) {

        const cleaned =
            cleanFamiliarMatchingPoints(batch);

        if (cleaned.length < 2) {

            throw new Error(
                "分割経路の補正座標が不足しています"
            );
        }

        if (merged.length > 0) {

            const last =
                merged[merged.length - 1];

            const first = cleaned[0];

            const gap =
                getFamiliarPathDistance(
                    last,
                    first
                );

            if (
                gap >
                FAMILIAR_MATCHING_CONFIG
                    .MAX_BATCH_JOIN_GAP_M
            ) {

                throw new Error(
                    "分割経路の接続部分が離れすぎています"
                );
            }
        }

        for (const point of cleaned) {

            const last =
                merged[merged.length - 1];

            if (
                last &&
                isSameFamiliarPathCoordinate(
                    last,
                    point
                )
            ) {
                continue;
            }

            merged.push(point);
        }
    }

    return merged;
}


// ========================================
// 6. 1経路のマップマッチング
// ========================================

async function matchFamiliarPath(
    path,
    options = {}
) {

    const startedAt = performance.now();

    const inputPoints =
        cleanFamiliarMatchingPoints(path.points);

    const maxRequests =
        options.maxRequests ??
        FAMILIAR_MATCHING_CONFIG.DEFAULT_MAX_REQUESTS;

    if (
        !Number.isInteger(maxRequests) ||
        maxRequests < 0
    ) {
        throw new Error("通信上限が正しくありません");
    }

    let requestCount = 0;

    try {

        const batches =
            splitFamiliarMatchingPoints(inputPoints);

        if (batches.length > maxRequests) {

            throw new Error(
                "APIリクエスト上限を超えています"
            );
        }

        const matchedBatches = [];

        //分割経路を順番に補正
        for (const batch of batches) {

            requestCount++;

            const snappedPoints =
                await requestFamiliarRoadMatching(
                    batch
                );

            const batchValidation =
                validateFamiliarMatchingResult(
                    batch,
                    snappedPoints
                );

            if (!batchValidation.valid) {

                throw new Error(
                    batchValidation.reasons.join(" / ")
                );
            }

            matchedBatches.push(snappedPoints);
        }

        const snappedPoints =
            mergeFamiliarMatchingBatches(
                matchedBatches
            );

        const validation =
            validateFamiliarMatchingResult(
                inputPoints,
                snappedPoints
            );

        if (!validation.valid) {

            throw new Error(
                validation.reasons.join(" / ")
            );
        }

        return {

            pathId: path.pathId,

            success: true,
            matched: true,

            inputPoints,
            snappedPoints,

            //描画時に使用する座標
            displayPoints: snappedPoints,

            segmentCount: path.segmentCount,

            requestCount,
            validation,

            elapsedMs:
                performance.now() - startedAt,

            error: null
        };

    } catch (error) {

        //失敗時は補正前の座標を使用
        return {

            pathId: path.pathId,

            success: false,
            matched: false,

            inputPoints,
            snappedPoints: null,

            displayPoints: inputPoints,

            segmentCount: path.segmentCount,

            requestCount,

            validation: null,

            elapsedMs:
                performance.now() - startedAt,

            error: error.message
        };
    }
}


// ========================================
// 7. 複数経路のマップマッチング
// ========================================

async function matchFamiliarPaths(
    paths,
    options = {}
) {

    if (!Array.isArray(paths)) {

        throw new Error(
            "習熟経路の形式が正しくありません"
        );
    }

    const startedAt = performance.now();

    const maxRequests =
        options.maxRequests ??
        FAMILIAR_MATCHING_CONFIG.DEFAULT_MAX_REQUESTS;

    if (
        !Number.isInteger(maxRequests) ||
        maxRequests < 0
    ) {

        throw new Error(
            "APIリクエスト上限が正しくありません"
        );
    }

    const results = [];

    let requestCount = 0;

    let matchedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;

    for (let i = 0; i < paths.length; i++) {

        const path = paths[i];

        let result;

        let inputPoints = [];

        let requiredRequests = 0;

        try {

            inputPoints =
                cleanFamiliarMatchingPoints(
                    path.points
                );

            requiredRequests =
                splitFamiliarMatchingPoints(
                    inputPoints
                ).length;

        } catch (error) {

            result = {

                pathId: path.pathId,

                success: false,
                matched: false,
                skipped: false,

                inputPoints,
                snappedPoints: null,

                displayPoints: inputPoints,

                segmentCount: path.segmentCount,

                requestCount: 0,

                validation: null,

                error: error.message
            };
        }

        //残りの通信回数を超える場合は送信しない
        if (
            !result &&
            requestCount + requiredRequests >
            maxRequests
        ) {

            result = {

                pathId: path.pathId,

                success: false,
                matched: false,
                skipped: true,

                inputPoints,
                snappedPoints: null,

                displayPoints: inputPoints,

                segmentCount: path.segmentCount,

                requestCount: 0,

                validation: null,

                error: "APIリクエスト上限に到達"
            };

        } else if (!result) {

            result = await matchFamiliarPath(
                path,
                {
                    maxRequests:
                        maxRequests - requestCount
                }
            );

            result.skipped = false;
        }

        requestCount += result.requestCount;

        if (result.matched) {

            matchedCount++;

        } else if (result.skipped) {

            skippedCount++;

        } else {

            failedCount++;
        }

        results.push(result);

        //進捗通知
        if (
            typeof options.onProgress === "function"
        ) {

            try {

                options.onProgress({

                    completed: i + 1,
                    total: paths.length,

                    requestCount,

                    matchedCount,
                    failedCount,
                    skippedCount,

                    pathId: path.pathId
                });

            } catch (error) {

                console.warn(
                    "進捗通知エラー:",
                    error
                );
            }
        }
    }

    return {

        results,

        summary: {

            inputPathCount: paths.length,

            matchedCount,
            failedCount,
            skippedCount,

            requestCount,
            maxRequests,

            displayPathCount:
                results.filter(
                    r => r.displayPoints.length >= 2
                ).length,

            elapsedMs:
                performance.now() - startedAt
        }
    };
}

// ========================================
// 8. マップマッチングの正式実行処理
// ========================================

let familiarMatchingRunning = false;
let familiarMatchingSession = null;

async function startFamiliarMatching() {

    if (familiarMatchingRunning) return;

    const button = document.getElementById(
        "familiarMatchingButton"
    );

    if (!appState.map) {
        alert("地図の読み込みを待ってください");
        return;
    }

    if (appState.navigationActive) {
        alert("ナビを停止してから実行してください");
        return;
    }

    familiarMatchingRunning = true;

    if (button) button.disabled = true;

    try {

        const paths = buildFamiliarPaths().paths;

        if (paths.length === 0) {
            alert("習熟経路がありません");
            return;
        }

        //元の経路が変化していないか確認
        const sourceKey = JSON.stringify(
            paths.map(path => ({
                pathId: path.pathId,
                points: path.points
            }))
        );

        //同じページ内では補正結果を再利用
        if (
            familiarMatchingSession &&
            familiarMatchingSession.sourceKey === sourceKey &&
            Date.now() < familiarMatchingSession.expiresAt
        ) {

            await drawMap(
                familiarMatchingSession.results
            );

            logMessage("補正済み経路を再利用しました");

            return;
        }

        const requestCount = paths.reduce(
            (sum, path) =>
                sum + splitFamiliarMatchingPoints(
                    path.points
                ).length,
            0
        );

        if (!confirm(
            `${paths.length}経路を補正します。\n` +
            `API通信予定：${requestCount}回\n` +
            "実行しますか？"
        )) {
            return;
        }

        const startedAt = Date.now();

        const result = await matchFamiliarPaths(
            paths,
            {
                maxRequests: requestCount,

                onProgress: progress => {

                    if (button) {

                        button.textContent =
                            `補正中 ${progress.completed}` +
                            `/${progress.total}`;
                    }
                }
            }
        );

        //メモリ上に一時保存
        const session = {
            sourceKey,
            results: result.results,
            expiresAt:
                startedAt + 24 * 60 * 60 * 1000
        };

        familiarMatchingSession = session;

        //24時間後に補正結果を破棄
        setTimeout(() => {

            if (familiarMatchingSession === session) {

                familiarMatchingSession = null;

                session.results = [];

                drawMap().catch(console.error);
            }

        }, Math.max(
            0,
            session.expiresAt - Date.now()
        ));

        await drawMap(result.results);

        logMessage(
            `マップマッチング完了：` +
            `成功${result.summary.matchedCount}経路、` +
            `失敗${result.summary.failedCount}経路`
        );

        console.table(result.summary);

    } catch (error) {

        console.error(error);

        logMessage(
            `マップマッチングエラー：${error.message}`
        );

    } finally {

        familiarMatchingRunning = false;

        if (button) {

            button.disabled = false;

            button.textContent =
                "マップマッチング開始";
        }
    }
}