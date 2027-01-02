async function initMap() {
    logMessage("GoogleMaps初期化完了");

    let  initialLocation = { lat: 35.681236, lng: 139.767125 };

    try {
        const pos = await getHybridLocation();
        if (pos) {
            initialLocation = pos;
            logMessage("初期位置を現在地に設定");
        }
    } catch (e) {
        logMessage("現在地を取得できなかったのでデフォルト位置を表示");
    }

    const mapInstance = new google.maps.Map(document.getElementById("map"), {
        center: initialLocation,
        zoom: 15,
        gestureHandling: "greedy",
        disableDefaultUI: false,
        mapId: "3d7b65239e3531fb68add898",
        heading: 0,
        tilt: 0,
        headingInteractionEnabled: true,
        titleInteractionEnabled: true
    });

    appState.map = mapInstance;

    //Directions関連の初期化
    appState.directionsService = new google.maps.DirectionsService();
    appState.directionsRenderer = new google.maps.DirectionsRenderer({
        map: mapInstance,
        suppressMarkers: true,
        suppressPolylines: true
    });

    //現在地マーカーの更新
    updateCurrentLocationMarker(initialLocation, 0, false);
    

    //マップクリックイベントの設定
    mapInstance.addListener("click", async (e) => {
        //google標準の吹き出しを抑制
        if (e.placeId) {
            e.stop();
        }
        
        const panel = document.getElementById("map-bottom-panel");

        //前回の仮マーカーを削除
        if (appState.tempMarker) {
            appState.tempMarker.setMap(null);
            appState.tempMarker = null;
        }

        if (window.currentInfoWindow) {
            window.currentInfoWindow.close();
        }

        const lat = e.latLng.lat();
        const lng = e.latLng.lng();

        appState.tempMarker = new google.maps.Marker({
            position: e.latLng,
            map: mapInstance,
            icon: "http://maps.google.co.jp/mapfiles/ms/icons/red-dot.png"
        });

        const selectedMarker = appState.tempMarker;

        const geocoder = new google.maps.Geocoder();
        geocoder.geocode({ location: e.latLng }, (results, status) => {
            if (appState.tempMarker !== selectedMarker) return;

            let addressText = "選択した位置";
            if (status === google.maps.GeocoderStatus.OK && results && results.length > 0) {
                addressText = results[0].formatted_address.replace(/^日本、/, '');
            } else {
                addressText = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
            }

            const addressDiv = document.getElementById("bottom-panel-address");
            const btn = document.getElementById("bottom-panel-btn");

            if (panel && addressDiv && btn) {
                addressDiv.innerText = addressText;
                panel.style.display = "block";

                const newBtn = btn.cloneNode(true);
                btn.parentNode.replaceChild(newBtn, btn);

                newBtn.addEventListener("click", () => {
                    setAsDestination(lat, lng);
                    panel.style.display = "none";
                });
            }
        });        
    });

    //ドラッグ操作のイベントリスナー
    mapInstance.addListener('drag', () => {
        appState.isUserInteracting = true;

        if (appState.interactionTimeout) {
            clearTimeout(appState.interactionTimeout);
        }
    });

    mapInstance.addListener('dragend', () => {
        if (appState.interactionTimeout) clearTimeout(appState.interactionTimeout);

        appState.interactionTimeout = setTimeout(() => {
            appState.isUserInteracting = false;
            logMessage("回転を再開します");
        }, 4000);
    });

    //目的地入力補完
    const input = document.getElementById("destinationInput");
    if (input) {
        const autocomplete = new google.maps.places.Autocomplete(input, {
        fields: ["geometry", "name", "formatted_address"],
        types: ["geocode", "establishment"]
        });

        autocomplete.addListener("place_changed", () => {
            logMessage("目的地が選択されました");
        });
    }

    //すべての初期化が終わった後にdrawmapを呼び出す
    const segmentsToDraw = getEffectiveFamiliarSegments();

    logMessage(
        `[地図初期加地]通常=${appState.frequentSegments.length}本` +
        `補完=${appState.bridgeSegments.length}本`
    );

    if (segmentsToDraw.length > 0) {
        await drawMap();
    }
}

//地図タップ時の情報パネルを閉じる
function closeMapBottomPanel() {
    const panel = document.getElementById("map-bottom-panel");

    if (panel) {
        panel.style.display = "none";
    }

    if (appState.tempMarker) {
        appState.tempMarker.setMap(null);
        appState.tempMarker = null;
    }

    if (window.currentInfoWindow) {
        window.currentInfoWindow.close();
        window.currentInfoWindow = null;
    }
}


/**
  * 吹き出しのボタンが押されたときに、正式に目的地としてセットする関数
  */
function setAsDestination(lat, lng) {
    if (appState.tempMarker) {
        appState.tempMarker.setMap(null);
        appState.tempMarker = null;
    }

    if (appState.destinationMarker) {
        appState.destinationMarker.setMap(null);
    }

    const latLng = new google.maps.LatLng(lat, lng);

    appState.destinationMarker = new google.maps.Marker({
        position: latLng,
        map: appState.map,
        icon: "http://maps.google.co.jp/mapfiles/ms/icons/blue-dot.png"
    });

    const geocoder = new google.maps.Geocoder();

    geocoder.geocode({ location: latLng }, (results, status) => {
        const input = document.getElementById("destinationInput");
        if (status === google.maps.GeocoderStatus.OK && results.length > 0) {
            if (input) input.value = results[0].formatted_address;
            logMessage(`地図タップから目的地を設定： ${results[0].formatted_address}`);
        } else {
            if (input) input.value = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
            logMessage(`地図タップから目的地を設定：座標 (${lat}, ${lng})`);
        }
    });
        
}

//近くでつながってる頻出区間をまとめる
function mergeConnectedSegments(segments, threshold = 25) {
    const remaining = [...segments];
    const merged = [];

    while (remaining.length > 0) {

        const first = remaining.shift();

        const current = {
            start: { ...first.start },
            end: { ...first.end },
            count: first.count
        };
        let connected = true;

        //つながる区間がなくなるまで探す
        while (connected) {
            connected = false;

            for (let i = 0; i < remaining.length; i++) {
                const segment = remaining[i];

                const endToStart = getDistanceMeters(
                    current.end.lat,
                    current.end.lng,
                    segment.start.lat,
                    segment.start.lng
                );

                const endToEnd = getDistanceMeters(
                    current.end.lat,
                    current.end.lng,
                    segment.end.lat,
                    segment.end.lng
                );

                const startToEnd = getDistanceMeters(
                    current.start.lat,
                    current.start.lng,
                    segment.end.lat,
                    segment.end.lng
                );

                const startToStart = getDistanceMeters(
                    current.start.lat,
                    current.start.lng,
                    segment.start.lat,
                    segment.start.lng
                );

                //後ろに繋げる
                if (endToStart <= threshold) {
                    current.end = { ...segment.end };
                    current.count = Math.max(current.count, segment.count);
                } else if (endToEnd <= threshold) {
                    current.end = { ...segment.start };
                    current.count = Math.max(current.count, segment.count);
                }

                //前に繋げる
                else if (startToEnd <= threshold) {
                    current.start = { ...segment.start };
                    current.count = Math.max(current.count, segment.count);
                } else if (startToStart <= threshold) {
                    current.start = { ...segment.end};
                    current.count = Math.max(current.count, segment.count);
                } else {
                    continue;
                }

                //使った区間を削除
                remaining.splice(i, 1);
                connected = true;

                break;
            }
        }
        merged.push(current);
    }
    return merged;
}

//習熟経路の描画
async function drawMap(matchingResults = []) {
    logMessage(
        `[drawMap開始]通常=${appState.frequentSegments.length}本` +
        `補完=${appState.bridgeSegments.length}本`
    );

    const currentMap = appState.map;

    if (!currentMap) {
        logMessage("地図インスタンスが未初期化のため、待機します");
        return;
    }

    const startTime = performance.now();

    //以前の描画処理が残ってれば中断
    appState.frequentDrawVersion = (appState.frequentDrawVersion || 0) + 1;

    const drawVersion = appState.frequentDrawVersion;

    //連続経路を生成
    const paths = appState.familiarPaths;

    logMessage(`算出済みの習熟経路を取得：${paths.length}経路`);

    //補正結果を整理
    const matchingMap = new Map();

    if (Array.isArray(matchingResults)) {
        for (const result of matchingResults) {
            if (
                result && 
                result.matched === true &&
                Array.isArray(result.inputPoints) &&
                Array.isArray(result.snappedPoints) &&
                result.snappedPoints.length >= 2 &&
                result.snappedPoints.every( isValidFamiliarCoordinate)
            ) {
                matchingMap.set(result.pathId, result);
            }
        }
    }

    //既存の習熟経路を削除
    if (appState.frequentPolylines) {
        appState.frequentPolylines.forEach(
            polyline => polyline.setMap(null)
        );
    }
    appState.frequentPolylines = [];

    if (paths.length === 0) {
        logMessage("描画する習熟経路がありません");
        return;
    }

    //描画設定
    const BATCH_SIZE = 150;

    const STOKE_COLOR = "#ff0000";
    const STOKE_OPACITY = 0.85;
    const STOKE_WEIGHT = 5;

    const drawGeometryKeys = new Set();

    let drawCount = 0;
    let matchedDrawCount = 0;
    let originalDrawCount = 0;
    let skippedCount = 0;
    let drawnPointCount = 0;

    //経路単位で描画
    for (let i = 0; i < paths.length; i += BATCH_SIZE) {
        if (drawVersion !== appState.frequentDrawVersion) {
            return;
        }

        const batch = paths.slice(i, i + BATCH_SIZE);

        for (const path of batch) {
            let displayPoints;
            let isMatched = false;

            try {
                const originalPoints = cleanFamiliarMatchingPoints(
                    path.points
                );

                displayPoints = originalPoints;

                const matchedResult = matchingMap.get(path.pathId);
                if (matchedResult){
                    const sameInput = 
                        originalPoints.length === matchedResult.inputPoints.length &&
                        originalPoints.every((point, index) => isSameFamiliarPathCoordinate( point, matchedResult.inputPoints[index]));

                        if (sameInput) {
                            const snappedPoints = cleanFamiliarMatchingPoints(matchedResult.snappedPoints);

                            const validation = validateFamiliarMatchingResult(originalPoints, snappedPoints);

                            if (validation.valid) {
                                displayPoints = snappedPoints;
                                isMatched = true;
                            }
                        }
                    }
                } catch (error) {
                    console.warn("習熟経路の座標処理エラー", path.pathId, error);

                    displayPoints = path.points;
                    isMatched = false;
                }

                //描画座標の最終確認
                if (!Array.isArray(displayPoints) || displayPoints.length < 2 || !displayPoints.every( isValidFamiliarCoordinate)) {
                    skippedCount++;
                    continue;
                }

                //同じ座標列の経路は重複して描画しない
                const coordinates = displayPoints.map( point => [point.lat, point.lng]);
                const forwardKey = JSON.stringify(coordinates);

                const reverseKey = JSON.stringify([...coordinates].reverse());

                const geometryKey = forwardKey < reverseKey ? forwardKey : reverseKey;

                if (drawGeometryKeys.has(geometryKey)) {
                    skippedCount++;
                    continue;
                }

                drawGeometryKeys.add(geometryKey);

                //1経路につきひとつのpolyline
                const polyline = new google.maps.Polyline({
                    path: displayPoints,
                    map: currentMap,
                    strokeColor: STOKE_COLOR,
                    strokeOpacity: STOKE_OPACITY,
                    strokeWeight: STOKE_WEIGHT,
                    clickable: false,
                    zIndex: 5
                });
            appState.frequentPolylines.push(
                polyline
            );

            drawCount++;

            drawnPointCount += displayPoints.length;

            if (isMatched) {
                matchedDrawCount++;
            } else {
                originalDrawCount++;
            }
        }

        await new Promise( resolve => setTimeout(resolve, 0));
    }

    //描画結果を記録
    if (drawVersion !== appState.frequentDrawVersion) {
        return;
    }

    const elapsedMs = performance.now() - startTime;

    const summary = {
        inputPathCount: paths.length,
        drawCount,
        matchedDrawCount,
        originalDrawCount,
        skippedCount,
        drawnPointCount,
        elapsedMs
    };
    logMessage(
        `習熟経路の描画完了：${drawCount}経路` +
        `(補正済み${matchedDrawCount}、` +
        `未補正${originalDrawCount})` +
        `、${(elapsedMs / 1000).toFixed(2)}秒`
    );
    console.table(summary);
    return summary;
}

function requestRoadRoute(start, end) {
    return new Promise((resolve) => {
        appState.directionsService.route(
            {
                origin: start,
                destination: end,
                travelMode: google.maps.TravelMode.WALKING,
                provideRouteAlternatives: false
            },
            (response, status) => {
                if (status !== "OK" || !response.routes || response.routes.length === 0) {
                    console.warn("道路取得失敗:", status);
                    resolve(null);
                    return;
                }
                const route = response.routes[0];

                if (route.overview_path && route.overview_path.length > 0) {
                    const path = route.overview_path.map(latLng => ({
                        lat: latLng.lat(),
                        lng: latLng.lng()
                    }));
                    resolve(path);
                } else {
                    console.warn("overview_pathがありません");
                    resolve(null);
                }              
            }
        );
    });
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function displayRoute(origin, destination){
    const currentMap = appState.map;
    clearAlternativePolylines();
    clearRoutePolylines();
    updateArrivalTime(null);
    
    appState.navigationActive = false;
    

    if (appState.destinationMarker) {
        appState.destinationMarker.setMap(null);
        appState.destinationMarker = null;
    }

    return new Promise((resolve, reject) => {
        appState.directionsService.route(
            {
                origin: origin,
                destination: destination,
                travelMode: google.maps.TravelMode.DRIVING,
                provideRouteAlternatives: true
            },
            (response, status) => {
                if (status === "OK" && response && response.routes && response.routes.length > 0) {
                    appState.lastDirectionsResponse = response;
                    appState.selectedRouteIndex = 0;

                    const familiarityScores = response.routes.map((route, index) => {
                        const score = calculateRouteFamiliarity(route);

                        logMessage(`ルート${index + 1}:走行履歴との一致率${score}%`);

                        return score;
                    });

                    appState.routeFamiliarityScores = familiarityScores;

                    appState.directionsRenderer.setOptions({
                        suppressPolylines: true,
                        suppressMarkers: true,
                    });

                    //すべての候補経路の表示範囲
                    const allRouteBounds = new google.maps.LatLngBounds();

                    response.routes.forEach((route, routeIdx) => {
                        const path = [];

                        route.legs.forEach(leg => {
                            leg.steps.forEach(step => {
                                step.path.forEach(latLng => {
                                    path.push(latLng);
                                    allRouteBounds.extend(latLng);
                                });
                            });
                        });

                        const isSelected = (routeIdx === appState.selectedRouteIndex);
                        const polyline = new google.maps.Polyline({
                            path: path,
                            map: currentMap,
                            strokeColor: isSelected ? "#4285F4" : "#4254F4",
                            strokeOpacity: isSelected ? 0.8 : 0.4,
                            strokeWeight: isSelected ? 6 : 4,
                            zIndex: isSelected ? 2 : 1
                        });

                        polyline.addListener('click', () => {
                            selectRoute(routeIdx);
                        });

                        appState.alternativePolylines.push({
                            index: routeIdx,
                            polyline: polyline,
                            routeData: route
                        });
                    });

                    updateRouteInfoUI(0);
                    renderRouteStepsList(0);

                    if (!appState.isRerouting && !allRouteBounds.isEmpty()) {
                        requestAnimationFrame(() => {
                            if (
                                !appState.navigationActive &&
                                appState.lastDirectionsResponse === response
                            ) {
                                currentMap.fitBounds(allRouteBounds, 40);
                            }
                        });
                    }

                    logMessage(`Google Maps 複数のルート (${response.routes.length}件)を表示しました`);

                    resolve(true);
                } else {
                    logMessage(`ルート検索に失敗しました: ${status}`);
                    appState.directionsRenderer.setDirections({ routes: [] });
                    clearAlternativePolylines();

                    const container = document.getElementById("routeStepsContainer");
                    if (container) {container.style.display = "none"};

                    resolve(false);
                }
            }
        );
    });
}
    
/**
 * ユーザーが特定のルートを選択したときの処理
 */
function selectRoute(index) {
    if (!appState.lastDirectionsResponse) return;
    appState.selectedRouteIndex = index;

    appState.alternativePolylines.forEach(item => {
        const isSelected = (item.index === index);
        item.polyline.setOptions({
            strokeColor: "#4285F4",
            strokeOpacity: isSelected ? 0.8 : 0.4,
            strokeWeight: isSelected ? 6 : 4,
            zIndex: isSelected ? 2 : 1
        });
    });

    updateRouteInfoUI(index);

    renderRouteStepsList(index);

    logMessage(`ルート ${index + 1} が選択されました`);
}

/**
 * 指定されたルートインデックスの全ステップをHTMLに書き出す
 * @param {number} routeIndex
 */
function renderRouteStepsList(routeIndex) {
    const response = appState.lastDirectionsResponse;
    if (!response || !response.routes[routeIndex]) return;

    const route = response.routes[routeIndex];

    const leg = route.legs[0];
    if (!leg) return;

    const steps = leg.steps || [];

    const listElement = document.getElementById("routeStepsList");
    const containerElement = document.getElementById("routeStepsContainer");

    if (listElement && containerElement) {
        listElement.innerHTML = "";

        if (steps.length === 0) {
            listElement.innerHTML = "<li>ステップ情報が取得できませんでした。</li>";
            return;
        }

        steps.forEach((step, idx) => {
            const li = document.createElement("li");
            li.style.marginBottom = "10px";
            li.style.fontSize = "14px";
            li.style.color = "#333";



            const cleanInstruction = (step.instructions || "").replace(/<[^>]*>/g, "");

            const distance = (step.distance && step.distance.text) ? step.distance.text : "";
            const duration = (step.duration && step.duration.text) ? step.duration.text : "";

            li.innerHTML = `<strong>${cleanInstruction}</strong> <span style="color: #666; font-size: 12px;">(${distance} / ${duration}</span>)`;
            listElement.appendChild(li);
        });

        containerElement.style.display = "block";
    }
}

/**
 * 到着予定時刻を表示する
 */
function updateArrivalTime(route) {
    const arrivalElement = document.getElementById("nav-arrival");
    if (!arrivalElement) return;

    if (!route?.legs?.length) {
        arrivalElement.textContent = "";
        return;
    }

    //経路全体の所要時間（秒）
    const durationSeconds = route.legs.reduce(
        (total, legs) => total + (leg.duration?.value || 0),
        0
    );

    const now = new Date();

    //現在時刻に所要時間を加算
    const arrivalTime = new Date(
        now.getTime() + durationSeconds * 1000
    );

    const timeText = arrivalTime.toLocaleTimeString("ja-JP", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    });

    const dateText = 
        arrivalTime.toDateString() !== now.toDateString()
        ? `${arrivalTime.getMonth() + 1}/${arrivalTime.getDate()}`
        : "";
    
    arrivalElement.textContent = `到着予定 ${dateText}${timeText}`;
}

/**
 * ルート情報をUIに更新する共通処理
 */
function updateRouteInfoUI(index) {
    const response = appState.lastDirectionsResponse;
    if (!response || !response.routes[index]) return;

    const route = response.routes[index];
    const leg = route.legs[0];
    if (!leg) return;

    const destinationInput = document.getElementById(`destinationInput`);
    const destinationPlace = destinationInput ? destinationInput.value.trim() : "目的地";
    const distanceText = leg.distance.text;
    const durationText = leg.duration.text;

    updateNavDisplay(
        `<span style="font-size: 22px; color: #ffffff; font-weight: bold; display: block; margin-bottom: 5px;"> 目的地： ${destinationPlace}</span>`,
        `<span style="font-size: 18px; color: #ffffff; font-weight: bold; display: block;">総距離 ${distanceText} / 所要時間 ${durationText}</span>`,
        "#2c3e50"
    );

    updateArrivalTime(route);
}


/**
 * 複数ルート用のポリラインをクリア
 */
function clearAlternativePolylines() {
    if (appState.alternativePolylines && appState.alternativePolylines.length > 0) {
        appState.alternativePolylines.forEach(item => item.polyline.setMap(null));
        appState.alternativePolylines = [];
    }
}

/**
 * 全てのナビゲーション情報を完全に消去してリセットする
 */
function clearAllNavigation() {
    //ポリライン・マーカー等のリセット
    appState.resetNavigation();

    //現在の走行IDを終了
    appState.currentTrackId = null;

    //入力欄のリセット
    const input = document.getElementById("destinationInput");
    if (input) input.value = "";

    //ナビ案内上部パネルの非表示
    const navPanel = document.getElementById("nav-panel");
    if (navPanel) navPanel.style.display = "none";

    //ステップパネルの非表示と中身クリア
    const stepsContainer = document.getElementById("routeStepsContainer");
    const stepsList = document.getElementById("routeStepsList");
    if (stepsContainer) stepsContainer.style.display = "none";
    if (stepsList) stepsList.innerHTML = "";

    //状態ラベルのリセット
    const statusLabel = document.getElementById("statusLabel");
    if (statusLabel) {
        statusLabel.innerText = "状態：待機中";
        statusLabel.style.color = "#333";
    }

    //下部タップパネル
    const bottomPanel = document.getElementById("map-bottom-panel");
    if (bottomPanel) bottomPanel.style.display = "none";

    logMessage("すべての目的地、ピン、経路、および画面表示をリセットしました");
}

/**
 * 目的地入力欄のオールデリートボタンが押されたときの処理
 */
function clearDestinationInputOnly() {
    const input = document.getElementById("destinationInput");
    if (input) {
        input.value = "";
        input.focus();
    }
    logMessage("目的地の文字入力をクリアしました");

}

async function testRoadMatching(points) {
    if (!appState.map) {
        console.error("地図が初期化されてません");
        return;
    }

    try {
        const response = await fetch("/api/snap-roads", {
            method: "POST",
            headers: {
                "Content-Type" : "application/json"
            },
            body: JSON.stringify({ points })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "Roads API error");
        }

        if (!data.points || data.points.length < 2) {
            console.error("道路上の地点が取得できませんでした");
            return;
        }

        //前回のテスト戦を削除
        if (appState.testRoadPolyline) {
            appState.testRoadPolyline.setMap(null);
        }

        //道路形状を紫色で描画
        appState.testRoadPolyline = new google.maps.Polyline({
            path: data.points,
            map: appState.map,
            strokeColor: "#8b5cf6",
            strokeOpacity: 1,
            strokeWeight: 7,
            zIndex: 20
        });

        ///描画した道路が見える位置へ移動
        const bounds = new google.maps.LatLngBounds();

        data.points.forEach(point => {
            bounds.extend(point);
        });

        appState.map.fitBounds(bounds);

        console.log(`道路マッチング成功：${data.points.length}地点`);
    } catch (error) {
        console.error("道路マッチング失敗：", error);
    }
}

async function testColorRoadMatching(points) {
    if (!appState.map) {
        console.error("地図が初期化されてません");
        return;
    }

    const segments = getEffectiveFamiliarSegments();

    if (segments.length === 0) {
        console.error("習熟線分がありません");
        return;
    }

    try {
        const response = await fetch ("/api/snap-roads", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ points })
        });
        
        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.error || "Roads API error");
        }

        if (!data.points || data.points.length < 2) {
            console.error("道路形状が取得できませんでした");
            return;
        }

        //前回の色分けテスト戦を削除
        if (appState.testColorRoadPolyline) {
            appState.testColorRoadPolyline.forEach(
                line => line.setMap(null)
            );
        }
        appState.testColorRoadPolyline = [];

        const MATCH_THRESHOLD_M = 8;
        const MAX_LINK_M = 60;

        const counts = {
            red: 0,
            green: 0,
            purple: 0
        };

        for (let i = 1; i < data.points.length; i++) {
            const p1 = data.points[i - 1];
            const p2 = data.points[i];

            const length = getDistanceMeters(
                p1.lat, p1.lng, p2.lat, p2.lng
            );

            //長いと美区間は結ばない
            if (length > MAX_LINK_M) continue;

            const midLat = (p1.lat + p2.lat) / 2;
            const midLng = (p1.lng + p2.lng) / 2;

            let nearestNormal = Infinity;
            let nearestBridge = Infinity;

            for (const segment of segments) {
                const dist = getDistanceToSegmentMeters(
                    midLat,
                    midLng,
                    segment.start.lat,
                    segment.start.lng,
                    segment.end.lat,
                    segment.end.lng
                );

                if (segment.inferred) {
                    nearestBridge = Math.min(
                        nearestBridge, dist
                    );
                } else {
                    nearestNormal = Math.min(
                        nearestNormal, dist
                    );
                }
            }
            let color = "#8b5cf6";
            let type = "purple";

            if (nearestNormal <= MATCH_THRESHOLD_M && nearestNormal <= nearestBridge) {
                color = "#ff0000";
                type = "red";
            } else if (nearestBridge <= MATCH_THRESHOLD_M) {
                color = "#00a86b";
                type = "green";
            }
            const line = new google.maps.Polyline({
                path: [p1, p2],
                map: appState.map,
                strokeColor: color,
                strokeOpacity: 1,
                strokeWeight: 7,
                zIndex: 25,
                clickable: false
            });

            appState.testColorRoadPolyline.push(line);
            counts[type]++;
        }

        //以前の紫色のテスト戦を非表示
        if (appState.testRoadPolyline) {
            appState.testRoadPolyline.setMap(null);
            appState.testRoadPolyline = null;
        }

        const bounds = new google.maps.LatLngBounds();
        data.points.forEach(p => bounds.extend(p));
        appState.map.fitBounds(bounds);

        console.log("道路マッチング色分け結果:", counts);
        console.log("描画線分数", appState.testColorRoadPolyline.length);
    } catch (error) {
        console.error("色分けテスト失敗:", error);
    }
}

function openRoadCacheDB() {
    return new Promise ((resolve, reject) => {
        const request = indexedDB.open("road-matching-cache", 1);

        request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains("matchedRoutes")) {
                db.createObjectStore("matchedRoutes");
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function getCachedRoad(key) {
    const db = await openRoadCacheDB();

    return new Promise((resolve, reject) => {
        const tx = db.transaction("matchedRoutes", "readonly");
        const request = tx.objectStore("matchedRoutes").get(key);

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        tx.oncomplete = () => db.close();
    });
}

async function saveCachedRoad(key, points) {
    const db = await openRoadCacheDB();

    return new Promise((resolve, reject) => {
        const tx = db.transaction("matchedRoutes", "readwrite");
        tx.objectStore("matchedRoutes").put(points, key);

        tx.oncomplete = () => {
            db.close();
            resolve();
        };
        tx.onerror = () => reject(tx.error);
    });
}

async function testCachedRoadMatching() {
    const startTime = performance.now();

    if (!appState.map) {
        console.error("地図が初期化されていません");
        return;
    }

    //trackIdのある走行履歴を一つ選ぶ
    const allPoints = appState.allPoints || [];
    const first = allPoints.find(p => p.trackId);

    if (!first) {
        console.error("走行ID付きのGPX履歴がありません");
        return;
    }

    const track = allPoints
        .filter(p => p.trackId === first.trackId)
        .filter(p => 
            Number.isFinite(p.lat) && 
            Number.isFinite(p.lon) && 
            Number.isFinite(new Date(p.time).getTime())
        ).sort((a, b) => new Date(a.time) - new Date(b.time));

    //走行開始から連続する最大５０地点だけを使用
    const selected = [];

    for (const p of track) {
        if (selected.length >= 50) break;

        if (selected.length > 0) {
            const prev = selected[selected.length - 1];

            const gap = new Date(p.time) - new Date(prev.time);
            const distance = getDistanceMeters(prev.lat, prev.lon, p.lat, p.lon);

            if (gap <= 0 || gap > 600000 || distance > 200) {
                break;
            }
        }
        selected.push(p);
    }

    if (selected.length < 2) {
        console.error("連続するGPS地点が不足しています");
        return;
    }

    const points = selected.map(p => ({
        lat: p.lat,
        lng: p.lon
    }));

    //座標と走行IDを含めてキャッシュを選別
    const key = JSON.stringify({
        version: 1,
        trackId: first.trackId,
        points
    });

    try {
        let snapped = await getCachedRoad(key);
        const cacheHit = Array.isArray(snapped);

        if (!cacheHit) {
            console.log("Roads APIに問い合わせます");

            const response = await fetch("/api/snap-roads", {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({ points })
            });

            const data = await response.json();

            if (!response.ok) {
                throw new Error(data.error || "Roads API error");
            }

            snapped = data.points || [];

            if (snapped.length < 2) {
                console.warn("道路形状を取得できませんできた");
                return;
            }

            await saveCachedRoad(key, snapped);
            console.log("道路形状をIndexDBに保存しました");
        } else {
            console.log("保存済みの道路形状を再利用しました");
        }

        //前回の表示を消す
        if (appState.cachedRoadPolyline) {
            appState.cachedRoadPolyline.setMap(null);
        }

        appState.cachedRoadPolyline = new google.maps.Polyline({
            path: snapped,
            map: appState.map,
            strokeColor: "#8b5cf6",
            strokeOpacity: 1,
            strokeWeight: 6,
            zIndex: 30,
            clickable: false
        });

        const bounds = new google.maps.LatLngBounds();
        snapped.forEach(p => bounds.extend(p));
        appState.map.fitBounds(bounds);

        console.log("============= v4 キャッシュテスト=========");
        console.log("送信GPS地点数:", points.length);
        console.log("道路上の地点数:", snapped.length);
        console.log("キャッシュ使用:", cacheHit);
        console.log("対処時間:", (performance.now() - startTime).toFixed(1) + "ms");
    } catch(error) {
        console.error("キャッシュテスト失敗:", error);
    }

}