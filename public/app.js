/**
 * アプリのメインエントリーポイント＆初期化管理
 */

window.appState = {
    //地図・GoogleAPIインスタンス
    map: null,
    directionsService: null,
    directionsRenderer: null,

    //位置・トラッキング関連
    currentLocationMarker: null,
    destinationMarker: null,
    tempMarker: null,
    watchId: null,
    lastHeading: 0,
    markerAnimationId: null,
    targetLat: null,
    targetLng: null,
    targetHeading: null,
    currentDisplayedLat: null,
    currentDisplayedLng: null,
    currentDisplayedHeading: null,

    //ナビゲーション状態
    navigationActive: false,
    guidancePaused: false,
    currentTrackId: null,
    currentStepIndex: 0,
    steps: [],
    isRerouting: false,
    isUserInteracting: false,
    interactionTimeout: null,

    lastDirectionsResponse: null,
    selectedRouteIndex: 0,

    //ポリライン・データ
    routePolylines: [],
    activeTraveledPolyline: null,
    activeRemainingPolyline: null,
    alternativePolylines: [],
    frequentPolylines: [],

    allPoints: [],
    frequentSegments: [],
    frequentPoints: [],
    bridgeSegments: [],
    familiarPaths: [],
    gpxProcessed: false,

    resetNavigation() {
        finishCurrentTrack();
        
        this.navigationActive = false;
        this.currentStepIndex = 0;
        this.steps = [];
        this.isRerouting = false;

        if (this.watchId !== null) {
            navigator.geolocation.clearWatch(this.watchId);
            this.watchId = null;
        }

        if (this.tempMarker) {
            this.tempMarker.setMap(null);
            this.tempMarker = null;
        }

        if (this.destinationMarker) {
            this.destinationMarker.setMap(null);
            this.destinationMarker = null;
        }

        //ポリラインのクリア
        this.clearPolylines();

        if (this.directionsRenderer) {
            this.directionsRenderer.setDirections({ routes: [] });
        }

        this.lastDirectionsResponse = null;
        this.selectedRouteIndex = 0;
    },

    clearPolylines() {
        this.routePolylines.forEach(p => p.setMap(null));
        this.routePolylines = [];

        this.alternativePolylines.forEach(item => item.polyline?.setMap(null));
        this.alternativePolylines = [];

        if (this.activeTraveledPolyline) {
            this.activeTraveledPolyline.setMap(null);
            this.activeTraveledPolyline = null;
        }

        if (this.activeRemainingPolyline) {
            this.activeRemainingPolyline.setMap(null);
            this.activeRemainingPolyline = null;
        }
    }
};


//ログ切り替え関数
function toggleLogDisplay() {
    const logDiv = document.getElementById('log');
    if (logDiv) {
        logDiv.style.display = (logDiv.style.display === 'block') ? 'none' : 'block';
    }
}

//Google Maps APIロード
async function loadGoogleMaps() {
    try {
        const res = await fetch("/api/get-api-key");
        if (!res.ok) throw new  Error("APIキーの取得に失敗しました");
        const data = await res.json();
        const API_KEY = data.key;

        if (!API_KEY) {
            logMessage("Google Maps APIキーが設定されてません");
            return;
        }

        window.MAPS_API_KEY = API_KEY;

        ((g) => {
            var h, a, k, p = "The Google Maps Javascript API", c = "google", l = "importLibrary", q = "__ib__", m = document, b = window;
            b = b[c] || (b[c] = {});
            var d = b.maps || (b.maps = {}), r = new Set, e = new URLSearchParams, u = () => h || (h = new Promise(async (f, n) => {
                await (a = m.createElement("script"));
                e.set("libraries", [...r] + "");
                for (k in g) e.set(k.replace(/[A-Z]/g, t => "_" + t[0].toLowerCase()), g[k]);
                e.set("callback", c + ".maps." + q);
                a.src = `https://maps.${c}apis.com/maps/api/js?` + e;
                d[q] = f;
                a.onerror = () => h = n(Error(p + " could not load. "));
                a.nonce = m.querySelector("script[nonce]")?.nonce || "";
                m.head.append(a)
            }));
            d[l] ? console.warn(p + " only loads once. RE-referencing library %s.", r) : d[l] = (f, ...n) => r.add(f) && u().then(() => d[l] (f, ...n))
        })({
            key: API_KEY,
            v: "beta",
            language: "ja",
            mapIds: ["3d7b65239e3531fb68add898"]
        });

        await google.maps.importLibrary("maps");
        await google.maps.importLibrary("routes");
        await google.maps.importLibrary("places");

    
        await initMap();
        logMessage("Google Maps ロード完了");
            
    } catch (error) {
        logMessage(`APIキーのロードエラー： ${error.message}`);
        console.error("APIキーロードエラー", error);
    }
}

//イベントリスナーの登録
window.addEventListener("DOMContentLoaded", loadGoogleMaps);

window.addEventListener("load", async () => {
    
    try {
        logMessage("保存済みのログを確認しています");
        const allSaveData = await getAllPointsFromDB();

        if (allSaveData && allSaveData.length > 0) {
            appState.allPoints = allSaveData.map(d => ({ ...d }));
            logMessage(`合計 ${appState.allPoints.length} 地点の過去ログを読み込みました`);

            await loadOrCalculateFamiliarRoutes();

            logMessage(
                `[分析直後]通常=${appState.frequentSegments.length}本、` +
                `補完=${appState.bridgeSegments.length}本`
            );

            appState.gpxProcessed = true;

            if (appState.map) drawMap();
        } else {
            logMessage("保存されたログがありません。新しいGPXファイルを読み込んでください");
        }
    } catch (e) {
            console.error("初期読み込みエラー:", e);
    }
});

//GPX登録用データの生成
function prepareGpxImport(gpxText, sourceFile = "") {
    //GPXのトラック・連続区間を解析
    const parsed = parseGpxTracks( gpxText, sourceFile );

    //登録用GPS地点
    const points = [];

    //生成した走行履歴の情報
    const tracks = [];

    let generatedTrackCount = 0;
    let generatedSegmentCount = 0;

    //トラックごとに走行IDを発効
    for (const track of parsed.tracks) {
        const trackId = `gpx-${crypto.randomUUID()}`;
        generatedTrackCount++;

        const trackInfo = {
            trackId: trackId,
            trackSource: "gpx",
            sourceFile: sourceFile,
            gpxTrackIndex: track.trackIndex,
            trackName: track.trackName,
            pointCount: 0,
            segments: []
        };

        //連続区間ごとに区間ＩＤを発効
        for (const segment of track.segments) {
            const segmentId = `${trackId}_segment_${segment.segmentIndex}`;
            generatedSegmentCount++;
            
            const segmentInfo = {
                gpxSegmentId: segmentId,
                gpxSegmentIndex: segment.segmentIndex,
                pointCount: 0
            };

            //各ＧＰＸ地点に管理情報を付与
            for (const p of segment.points) {
                points.push({
                    ...p,
                    trackId: trackId,
                    trackSource: "gpx",
                    sourceFile: sourceFile,
                    gpxTrackIndex: track.trackIndex,
                    gpxSegmentIndex: segment.segmentIndex,
                    gpxSegmentId: segmentId
                });
                trackInfo.pointCount++;
                segmentInfo.pointCount++;
            }
            trackInfo.segments.push( segmentInfo );
        }
        tracks.push(trackInfo);
    }
    //生成した地点数の確認
    if (points.length !== parsed.validPointCount) {
        throw new Error("GPX登録用データの地点数が一致しません");
    }

    //登録用データと集計結果を返す
    return{
        sourceFile: sourceFile,
        points: points,
        tracks: tracks,
        totalTrackCount: parsed.totalTrackCount,
        totalSegmentCount: parsed.totalSegmentCount,
        totalPointCount: parsed.totalPointCount,
        validPointCount: parsed.validPointCount,
        invalidPointCount: parsed.invalidPointCount,
        emptyTrackCount: parsed.emptyTrackCount,
        emptySegmentCount: parsed.emptySegmentCount,
        generatedTrackCount: generatedTrackCount,
        generatedSegmentCount: generatedSegmentCount
    };
}

async function processFiles() {
    const fileInput = document.getElementById("gpxFileInput");
    const processButton = document.getElementById("processButton");
    const files = fileInput.files;

    if (!files || files.length === 0) {
        logMessage("GPXファイルを選択してください");
        return;
    }

    if (processButton.disabled) { return; }

    processButton.disabled = true;

    try {
        const allNewPoints = [];

        for (const file of files) {
            const gpxText = await file.text();
            
            const prepared = prepareGpxImport(gpxText, file.name);

            for (const point of prepared.points) {
                allNewPoints.push(point);
            }

            logMessage(
                `${file.name}:` +
                `${prepared.validPointCount}地点、` +
                `${prepared.generatedTrackCount}走行、`+
                `${prepared.generatedSegmentCount}区間`
            );

            if (prepared.invalidPointCount > 0) {
                logMessage(`無効地点：${prepared.invalidPointCount}地点`);
            } 
        }

        if (allNewPoints.length === 0) {
            logMessage("有効なGPXデータがありませんでした");
            return;
        }

        //重複を除外してindexedDBに保存
        const saveResult = await bulkSavePoints(allNewPoints);

        //保存済みGPSデータを取得
        const allSaveData = await getAllPointsFromDB();

        appState.allPoints = allSaveData.map(d => ({ ...d }));

        logMessage(`DB実保存件数：${appState.allPoints.length}`);

        //習熟経路の取得・再算出
        await loadOrCalculateFamiliarRoutes();

        logMessage(
            `[分析直後]通常=${appState.frequentSegments.length}本、` +
            `補完=${appState.bridgeSegments.length}本`
        );

        appState.gpxProcessed = true;

        if (appState.map) { await drawMap(); }

        //実際の保存結果を表示
        logMessage(
            `GPXファイルの保存完了：` +
            `${saveResult.savedCount}地点を追加しました`
        );
        logMessage(`重複による除外：${saveResult.duplicateCount}地点`);
    } catch (error) {
        console.error("GPX処理エラー:", error);
        logMessage(`GPX処理エラー：${error.message}`);
    } finally {
        processButton.disabled = false;
    }
}


// ========================================
// JSONバックアップからGPSデータを復元
// ========================================

let isRestoringLocationLogs = false;

async function importLocationLogs() {

    if (isRestoringLocationLogs) {
        return;
    }

    const fileInput =
        document.getElementById("jsonFileInput");

    const restoreButton =
        document.getElementById("restoreButton");

    const file = fileInput.files[0];

    if (!file) {
        alert("JSONファイルを選択してください");
        return;
    }

    if (
        appState.navigationActive ||
        appState.watchId !== null ||
        appState.currentTrackId !== null
    ) {
        alert("走行履歴を終了してから実行してください");
        return;
    }

    isRestoringLocationLogs = true;
    restoreButton.disabled = true;

    let committed = false;

    try {

        // JSONファイルの読み込み
        const jsonText = await file.text();
        const points = JSON.parse(jsonText);

        // 復元対象データの検証
        const validation =
            validateLocationBackup(points);

        console.table(validation);

        if (validation.invalidCount !== 0) {
            throw new Error(
                "無効なGPS地点が含まれています"
            );
        }

        // 現在のDBデータを取得
        const currentPoints =
            await getAllPointsFromDB();

        // 復元内容の確認
        const message = [
            "GPSデータの復元内容",
            "",
            `ファイル名：${file.name}`,
            `現在の地点数：${currentPoints.length}`,
            `復元後の地点数：${validation.totalCount}`,
            `重複地点数：${validation.duplicateCount}`,
            `走行IDなし：${validation.noIdCount}`,
            `走行ID数：${validation.trackCount}`,
            "",
            "現在のGPSデータは置き換えられます。",
            "",
            "バックアップを作成しますか？"
        ].join("\n");

        if (!confirm(message)) {
            logMessage("復元処理をキャンセルしました");
            return;
        }

        // 現在のデータをバックアップ
        const backupJson =
            JSON.stringify(currentPoints, null, 2);

        const blob = new Blob(
            [backupJson],
            { type: "application/json" }
        );

        const url = URL.createObjectURL(blob);

        const a = document.createElement("a");

        a.href = url;

        a.download =
            `gps-before-restore-${Date.now()}.json`;

        document.body.appendChild(a);

        a.click();
        a.remove();

        setTimeout(() => {
            URL.revokeObjectURL(url);
        }, 60000);

        // バックアップ保存の最終確認
        if (!confirm(
            "バックアップファイルが実際に保存されたことを確認してください。\n\n" +
            "確認できた場合のみOKを押してください。\n\n" +
            "現在のGPSデータを置き換えます。"
        )) {
            logMessage("復元処理をキャンセルしました");
            return;
        }

        // IndexedDBのデータを置き換える
        const restoredCount =
            await replaceLocationLogs(
                points,
                currentPoints
            );

        committed = true;

        // 保存後のデータを読み込む
        const savedPoints =
            await getAllPointsFromDB();

        if (
            JSON.stringify(savedPoints) !==
            JSON.stringify(points)
        ) {
            throw new Error(
                "保存後のデータが一致しません"
            );
        }

        // アプリ内のGPSデータを更新
        appState.allPoints =
            savedPoints.map(p => ({ ...p }));

        // 習熟経路を再算出
        appState.frequentSegments = [];
        appState.bridgeSegments = [];
        appState.frequentPoints = [];
        appState.familiarPaths = [];

        await loadOrCalculateFamiliarRoutes();

        appState.gpxProcessed = true;

        if (appState.map) {
            drawMap();
        }

        logMessage(
            `GPSデータの復元完了：${restoredCount}地点`
        );

        console.table({
            "復元前の地点数": currentPoints.length,
            "復元後の地点数": savedPoints.length,
            "通常線分数": appState.frequentSegments.length,
            "補完線分数": appState.bridgeSegments.length,
            "習熟円数": appState.frequentPoints.length,
            "復元結果": "OK"
        });

        alert(
            `GPSデータの復元が完了しました。\n` +
            `${restoredCount}地点`
        );

        fileInput.value = "";

    } catch (error) {

        console.error("GPS復元エラー:", error);

        logMessage(
            `GPS復元エラー：${error.message}`
        );

        if (committed) {
            alert(
                "DBの置き換えは完了しましたが、" +
                "その後の確認または表示更新に失敗しました。\n" +
                error.message
            );
        } else {
            alert(
                `GPSデータの復元に失敗しました。\n` +
                error.message
            );
        }

    } finally {

        isRestoringLocationLogs = false;
        restoreButton.disabled = false;

    }
}
