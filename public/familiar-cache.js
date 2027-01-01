//算出済み習熟経路の保存・取得・再利用
const FAMILIAR_CACHE_CONFIG = Object.freeze({
    DB_NAME: "familiar-route-cache",
    DB_VERSION: 1,
    STORE_NAME: "familiarRoutes",
    CACHE_KEY: "latest",
    ALGORITHM_VERSION: "1.0.9"
});

let familiarCacheDBPromise = null;

//習熟経路専用DBを開く
function openFamiliarCacheDB() {
    if (familiarCacheDBPromise) {
        return familiarCacheDBPromise;
    }

    familiarCacheDBPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(
            FAMILIAR_CACHE_CONFIG.DB_NAME,
            FAMILIAR_CACHE_CONFIG.DB_VERSION
        );

        request.onupgradeneeded = () => {
            const db = request.result;

            if (!db.objectStoreNames.contains(FAMILIAR_CACHE_CONFIG.STORE_NAME)) {
                db.createObjectStore(
                    FAMILIAR_CACHE_CONFIG.STORE_NAME,
                    { keyPath: "id" }
                );
            }
        };

        request.onsuccess = () => {
            const db = request.result;

            db.onversionchange = () => {
                db.close();
                familiarCacheDBPromise = null;
            };
            resolve(db);
        };
        request.onerror = () => {
            familiarCacheDBPromise = null;
            reject(request.error);
        };
    });
    return familiarCacheDBPromise;
}

//GPSデータの更新状態を識別する
async function createFamiliarSourceRevision(points) {
    if (!Array.isArray(points)) {
        throw new TypeError("GPSデータは配列で指定してください");
    }

    //GPSデータ全体から識別用ハッシュを生成
    const sourceText = JSON.stringify(points);

    const sourceBytes = new TextEncoder().encode(
        sourceText
    );

    const hashBuffer = await crypto.subtle.digest(
        "SHA-256",
        sourceBytes
    );

    return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, "0")).join("")
}

//保存済み習熟経路を取得する
async function getFamiliarCache() {
    const db = await openFamiliarCacheDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(
            FAMILIAR_CACHE_CONFIG.STORE_NAME,
            "readonly"
        );

        const store = tx.objectStore(
            FAMILIAR_CACHE_CONFIG.STORE_NAME
        );

        const request = store.get(
            FAMILIAR_CACHE_CONFIG.CACHE_KEY
        );

        request.onsuccess = () => {
            resolve(request.result || null);
        };

        request.onerror = () => {
            reject(request.error);
        };

        tx.onabort = () => {
            reject(tx.error);
        };
    });
}

//算出済み習熟経路を保存する
async function saveFamiliarCache(
    sourceRevision,
    calculatedAt = Date.now()
) {
    if (!sourceRevision) {
        throw new Error("GPSデータの更新識別情報がありません");
    }
    
    const cacheData = {
        id: FAMILIAR_CACHE_CONFIG.CACHE_KEY,
        algorithmVersion: FAMILIAR_CACHE_CONFIG.ALGORITHM_VERSION,
        calculatedAt,
        sourcePointCount: appState.allPoints.length,
        sourceRevision,
        frequentSegments: appState.frequentSegments,
        bridgeSegments: appState.bridgeSegments,
        frequentPoints: appState.frequentPoints,
        familiarPaths: appState.familiarPaths
    };

    const db = await openFamiliarCacheDB();

    return new Promise((resolve, reject) => {
        const tx = db.transaction(
            FAMILIAR_CACHE_CONFIG.STORE_NAME,
            "readwrite"
        );

        const store = tx.objectStore(
            FAMILIAR_CACHE_CONFIG.STORE_NAME
        );

        store.put(cacheData);

        tx.oncomplete = () => {
            logMessage("習熟経路をキャッシュに保存しました");
    
            resolve(cacheData);
        };
        tx.onerror = () => {
            reject(tx.error);
        };

        tx.onabort = () => {
            reject(tx.error);
        };
    });
}

//キャッシュが再利用可能か確認する
function isFamiliarCacheValid(
    cache,
    sourceRevision,
    sourcePoints,
    nowMs =Date.now()
) {
    if (!cache) {
        return false;
    }

    //算出アルゴリズムの変更を確認
    if (cache.algorithmVersion !== FAMILIAR_CACHE_CONFIG.ALGORITHM_VERSION) {
        return false;
    }

    //GPSデータの変更を確認
    if (cache.sourceRevision !== sourceRevision || cache.sourcePointCount !== sourcePoints.length) {
        return false;
    }

    //保存されたデータ構造を確認
    if (
        !Array.isArray(cache.frequentSegments) ||
        !Array.isArray(cache.bridgeSegments) ||
        !Array.isArray(cache.frequentPoints) || 
        !Array.isArray(cache.familiarPaths)
    ) {
        return false;
    }

    const calculatedMs = cache.calculatedAt;

    if(!Number.isFinite(calculatedMs) || calculatedMs > nowMs) {
        return false;
    }

    //算出時点の直近一か月の開始日時
    const oldStart = new Date(calculatedMs);

    oldStart.setMonth(
        oldStart.getMonth() - 1
    );

    //現在の直近１か月の開始日時
    const newStart = new Date(nowMs);
    newStart.setMonth(newStart.getMonth() - 1);

    const oldStartMs = oldStart.getTime();
    const newStartMs = newStart.getTime();

    //直近１か月の対象が変化してないか確認
    for (const point of sourcePoints) {
        const timeMs = new Date(point.time).getTime();

        if (!Number.isFinite(timeMs)) {
            continue;
        }

        //未来のGPS記録が集計対象になったか確認
        const wasFuture = timeMs > calculatedMs;
        const isFuture = timeMs > nowMs;

        if (wasFuture !== isFuture) {
            return false;
        }

        //直近1か月の集計対象が変化したか確認
        const wasRecent = timeMs >= oldStartMs && timeMs <= calculatedMs;

        const isRecent = timeMs >= newStartMs && timeMs <= nowMs;

        if (wasRecent !== isRecent) {
            return false;
        }
    }
    return true;
}

//通常の習熟線分と補完線分から連続経路を生成
function updateFamiliarPaths() {
    const result = buildFamiliarPaths(
        appState.frequentSegments,
        appState.bridgeSegments
    );

    appState.familiarPaths = result.representativePaths;

    logMessage(
        `経路統合前：${result.paths.length}本、` +
        `統合後：${appState.familiarPaths.length}本`);

    logMessage(
        `補完時の確定接続：${result.summary.confirmedConnectionCount}組、` +
        `再探索対象：${result.summary.searchedEndpointCount}端点、` +
        `比較：${result.summary.comparedPairCount}組`
    );

    logMessage(`最長連続経路：${result.summary.maxPathSegmentCount}線分`);
}

//保存済み習熟経路をappStateに復元
function restoreFamiliarCache(cache) {
    appState.frequentSegments = structuredClone(cache.frequentSegments);
    appState.bridgeSegments = structuredClone(cache.bridgeSegments);
    appState.frequentPoints = structuredClone(cache.frequentPoints);
    appState.familiarPaths = structuredClone(cache.familiarPaths);

    logMessage(`連続習熟経路：${appState.familiarPaths.length}本（キャッシュから復元）`);

    logMessage("保存済みの習熟経路を読み込みました");
}

// 7. 習熟経路の読み込み・再計算
async function loadOrCalculateFamiliarRoutes() {
    const startTime = performance.now();

    const sourcePoints = appState.allPoints;

    let sourceRevision = null;

    try {
        sourceRevision =
            await createFamiliarSourceRevision(
                sourcePoints
            );

        const cache = await getFamiliarCache();

        if (
            isFamiliarCacheValid(
                cache,
                sourceRevision,
                sourcePoints
            )
        ) {
            restoreFamiliarCache(cache);

            const elapsed =
                performance.now() - startTime;

            logMessage(
                `キャッシュ読み込み時間：` +
                `${elapsed.toFixed(1)}ms`
            );

            return {
                mode: "cache",
                elapsed
            };

        }

    } catch (error) {
        console.warn(
            "習熟経路キャッシュ読み込みエラー",
            error
        );
    }

    // キャッシュが使用できない場合は
    // 既存の習熟経路算出処理を実行
    logMessage("習熟経路を新しく算出します");

    const calculatedAt = Date.now();

    calculateFrequentSegments();

    updateFamiliarPaths();

    if (sourceRevision) {
        try {

            await saveFamiliarCache(
                sourceRevision,
                calculatedAt
            );
        } catch (error) {
            console.warn(
                "習熟経路キャッシュ保存エラー",
                error
            );
        }
    }

    const elapsed =
        performance.now() - startTime;

    logMessage(
        `習熟経路算出・保存時間：` +
        `${elapsed.toFixed(1)}ms`
    );

    return {
        mode: "calculated",
        elapsed
    };
}


// 8. 習熟経路キャッシュのみを削除

async function clearFamiliarCache() {
    const db = await openFamiliarCacheDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(
            FAMILIAR_CACHE_CONFIG.STORE_NAME,
            "readwrite"
        );

        const store = tx.objectStore(
            FAMILIAR_CACHE_CONFIG.STORE_NAME
        );

        store.delete(
            FAMILIAR_CACHE_CONFIG.CACHE_KEY
        );

        tx.oncomplete = () => {
            logMessage(
                "習熟経路キャッシュを削除しました"
            );

            resolve();
        };

        tx.onerror = () => {
            reject(tx.error);
        };

        tx.onabort = () => {
            reject(tx.error);
        };
    });
}
