/**
 * 経路ナビを開始・再開する
 * @param {object} leg - route.legs[0]
 */
function startStepNavigation(leg, resume = false) {
    if (!leg || !leg.steps) {
        logMessage("ナビ開始エラー：leg情報が不足しています")
        return;
    }

    appState.isRerouting = false;
    appState.steps = leg.steps;
    if (!resume) {
        appState.currentStepIndex = 0;
    }
    appState.navigationActive = true;

    if (typeof clearAlternativePolylines === 'function') {
        clearAlternativePolylines();
    }

    drawAllRouteSteps();

    const listElement = document.getElementById("routeStepsList");
    if (listElement) {
        const items = listElement.getElementsByTagName("li");
        for (let i = 0; i < items.length; i++) {
            items[i].id = `step-item-${i}`;
        }
    }

    const bounds = appState.lastDirectionsResponse?.routes?.[0]?.bounds;
    const currentMap = appState.map;
    
    if (bounds && currentMap?.fitBounds ) {
        currentMap.fitBounds(bounds);
    } else {
        console.warn("DirectionsAPIレスポンスからboundsが取れませんでした");
    }
    logMessage(`ナビ開始： ${appState.steps.length}ステップ`);
    showCurrentStep();
}

/**
 * ルートの全てのステップを最初に青い線で描画する
 */
function drawAllRouteSteps() {
    clearRoutePolylines();

    if (!appState.steps || appState.steps.length === 0) return;

    appState.steps.forEach((step, index) => {
        let path = step.path;
        if (!path) {
            const startLoc = toLatLngObj(step.start_location);
            const endLoc = toLatLngObj(step.end_location);
            path = (startLoc && endLoc) ? [startLoc, endLoc] : [];
        }

        const polyline = new google.maps.Polyline({
            path: path,
            map: appState.map,
            strokeColor: "#0000FF",
            strokeOpacity: 0.7,
            strokeWeight: 6
        });

        polyline.stepIndex = index;
        polyline.rawPath = path;

        appState.routePolylines.push(polyline);
    });
}

/**
 * [1メートル単位で塗りつぶすコアロジック]
 * 現在地を基に現在のステップの線を走破済みと未走行にリアルタイム分割する
 * @param {{lat: number, lng: number}} currentLocation -現在地の座標
 * @param {number} currentIdx -現在のステップ番号
 */
function updateFineGrainedRouteColor(currentLocation, currentIdx) {
    if (!appState.routePolylines || appState.routePolylines.length === 0) return;

    const currentMap = appState.map;

    const ON_ROUTE_THRESHOLD_M = 15;

    let isOffRoute = false;
    let closestVertexIndex = 0;
    let minDistance = Infinity;

    const currentPolyline = appState.routePolylines.find(p => p.stepIndex === currentIdx);

    if (currentPolyline && currentPolyline.rawPath && currentPolyline.rawPath.length > 0) {
        const rawPath = currentPolyline.rawPath;

        for (let i = 0; i < rawPath.length; i++) {
            const vertex = rawPath[i];

            const vLat = (typeof vertex.lat === 'function') ? vertex.lat() : vertex.lat;
            const vLng = (typeof vertex.lng === 'function') ? vertex.lng() : vertex.lng;
            const dist = getDistanceMeters(currentLocation.lat, currentLocation.lng, vLat, vLng);

            if (dist < minDistance) {
                minDistance = dist;
                closestVertexIndex = i;
            }
        }

        isOffRoute = minDistance >= ON_ROUTE_THRESHOLD_M;
        console.log("色変更チェック",{ minDistance, isOffRoute, currentIdx, closestVertexIndex });
        console.log("ルート頂点数",currentPolyline?.rawPath?.length);
    }

    appState.routePolylines.forEach((polyline) => {
        if (polyline.stepIndex < currentIdx) {
            polyline.setOptions({
                strokeColor: "#888888",
                strokeOpacity: 0.4,
                strokeWeight: 4,
            });
        }
        else if (polyline.stepIndex > currentIdx) {
            polyline.setOptions({
                strokeColor: "#0000ff",
                strokeOpacity: 0.7,
                strokeWeight: 6,
            });
        }
        else if (polyline.stepIndex === currentIdx) {
            if (isOffRoute) {
                if (appState.activeTraveledPolyline) appState.activeTraveledPolyline.setMap(null);
                if (appState.activeRemainingPolyline) appState.activeRemainingPolyline.setMap(null);

                polyline.setOptions({
                    strokeColor: "#0000ff",
                    strokeOpacity: 0.7,
                    strokeWeight: 6,
                });
                polyline.setMap(currentMap);
                return;
            }

            polyline.setMap(null);

            const rawPath = polyline.rawPath;
            if (!rawPath || rawPath.length === 0) return;

            const traveledCoords = [];

            for (let i = 0; i <= closestVertexIndex; i++) {
                traveledCoords.push(rawPath[i]);
            }

            traveledCoords.push(new google.maps.LatLng(currentLocation.lat,currentLocation.lng));

            const remainingCoords = [new google.maps.LatLng (currentLocation.lat, currentLocation.lng)];
            for (let i = closestVertexIndex + 1; i < rawPath.length; i++) {
                remainingCoords.push(rawPath[i]);
            }

            if (!appState.activeTraveledPolyline) {
                appState.activeTraveledPolyline = new google.maps.Polyline({
                    path: traveledCoords,
                    map: currentMap,
                    strokeColor: "#888888",
                    strokeOpacity: 0.4,
                    strokeWeight: 4,
                });
            } else {
                appState.activeTraveledPolyline.setPath(traveledCoords);
                appState.activeTraveledPolyline.setMap(currentMap);
            }

            if (!appState.activeRemainingPolyline) {
                appState.activeRemainingPolyline = new google.maps.Polyline({
                    path: remainingCoords,
                    map: currentMap,
                    strokeColor: "#0000ff",
                    strokeOpacity: 0.8,
                    strokeWeight: 6,
                });
            } else {
                appState.activeRemainingPolyline.setPath(remainingCoords);
                appState.activeRemainingPolyline.setMap(currentMap);
            }
        }
    });
}

/**
 * 現在のステップ情報をマップとログに表示
 */
function showCurrentStep() {
    if (!appState.navigationActive) {
        return;
    }

    if (appState.currentStepIndex >= appState.steps.length) {
        logMessage("目的地に到着しました");

        finishCurrentTrack();

        updateNavDisplay("目的地に到着しました", "");

        document.getElementById('routestartButton').style.display = 'none';
        document.getElementById('startButton').style.display = 'none';
        document.getElementById('stopButton').style.display = 'none';

        return;
    }
    
    const step = appState.steps[appState.currentStepIndex];
    const instruction = (step.instructions || "").replace(/<[^>]*>/g, "");
    const distance = step.distance.text;
    const duration = step.duration.text;

    logMessage(`次の案内： ${instruction} (${distance}, ${duration})`);
    updateNavDisplay(instruction, `${distance}・${duration}`);

    let startLoc = toLatLngObj(step.start_location);
    if (startLoc) {
        updateFineGrainedRouteColor(startLoc, appState.currentStepIndex);
    }
    if (appState.map) appState.map.setZoom(15);
}

function toLatLngObj(loc) {
    if (!loc) return null;
    let lat, lng;
    if (typeof loc.lat === 'function') lat = loc.lat();
    else if (typeof loc.lat === "number") lat = loc.lat;

    if (typeof loc.lng === 'function') lng = loc.lng();
    else if (typeof loc.lng === 'number') lng = loc.lng;

    if (typeof lat === 'number' && typeof lng === 'number') return {lat, lng};
    return null;
}

function clearRoutePolylines() {
    if (appState.routePolylines && appState.routePolylines.length > 0) {
        appState.routePolylines.forEach(p => p.setMap(null));
    }
    appState.routePolylines = [];

    if (appState.activeTraveledPolyline) {
        appState.activeTraveledPolyline.setMap(null);
        appState.activeTraveledPolyline = null;
    }

    if (appState.activeRemainingPolyline) {
        appState.activeRemainingPolyline.setMap(null);
        appState.activeRemainingPolyline = null;
    }
}

/**
 * 現在地から以降のステップの中で最も近いステップを探し、
 * ユーザーが現在のステップから外れたとみなせる場合のみ案内をスキップする
 * @param {{lat: number, lng: number}} currentLocation
 */
function skipToNearestStep(currentLocation) {
    try {
        if (!appState.steps || appState.steps.length === 0 || !appState.navigationActive) {
            return;
        } 

        if (appState.isRerouting) return;

        const currentStep = appState.steps[appState.currentStepIndex];
        let currentStepPath = currentStep.path || [];
        if (currentStepPath.length === 0) {
            const sLoc = toLatLngObj(currentStep.start_location);
            const eLoc = toLatLngObj(currentStep.end_location);
            currentStepPath = (sLoc && eLoc) ? [sLoc, eLoc] : [];
        }

        let distanceFromCurrentStepLine = Infinity;
        currentStepPath.forEach(vertex => {
            const vLat = (typeof vertex.lat === 'function') ? vertex.lat() : vertex.lat;
            const vLng =(typeof vertex.lng === 'function') ? vertex.lng() : vertex.lng;
            const dist = getDistanceMeters(currentLocation.lat, currentLocation.lng, vLat, vLng);
            if (dist < distanceFromCurrentStepLine) {
                distanceFromCurrentStepLine = dist;
            }
        });

        const ON_ROUTE_THRESHOLD_M = 15;
        const REROUTE_THRESHOLD_M = 120;

    
        if (distanceFromCurrentStepLine < ON_ROUTE_THRESHOLD_M) {
            return;
        }

        if (distanceFromCurrentStepLine >= REROUTE_THRESHOLD_M) {
            appState.isRerouting = true;

            logMessage("ルートから離れました。自動リルートを開始します");

            if (typeof speakText === 'function') {
                speakText("ルートから外れました。");
            }
            const navInstruction = document.getElementById("nav-instruction");
            if (navInstruction) {
                navInstruction.innerText = "経路を再検索しています";
            }

            if (typeof requestRouteDrawing === 'function') {
                requestRouteDrawing(currentLocation);
            }
            return;
        }

        let closestStepIndex = appState.currentStepIndex;
        let minDistance = Infinity;
        const SNAP_THRESHOLD_M = 60;

        for (let i = appState.currentStepIndex + 1; i < appState.steps.length; i++) {
            const step = appState.steps[i];
            let path = step.path || [];
            if (path.length === 0) {
                const sLoc = toLatLngObj(step.start_location);
                const eLoc = toLatLngObj(step.end_location);
                path = (sLoc && eLoc) ? [sLoc, eLoc] : [];
            }

            path.forEach((vertex) => {
                const vLat = (typeof vertex.lat === 'function') ? vertex.lat() : vertex.lat;
                const vLng = (typeof vertex.lng === 'function') ? vertex.lng() : vertex.lng;
                const dist = getDistanceMeters(currentLocation.lat, currentLocation.lng, vLat, vLng);
                if (dist < minDistance) {
                    minDistance = dist;
                    closestStepIndex = i;
                }
            });
        }

        if (minDistance < SNAP_THRESHOLD_M && closestStepIndex > appState.currentStepIndex && minDistance < distanceFromCurrentStepLine) {
            logMessage(`ルート復帰検知：現在のステップから離れたため、案内をスキップします`);
            appState.currentStepIndex = closestStepIndex;
            showCurrentStep();

            updateFineGrainedRouteColor(currentLocation, appState.currentStepIndex);
            updateRemainingDistance(currentLocation);

            const nextStepObj = appState.steps[appState.currentStepIndex];
            if (nextStepObj && typeof speakText === 'function') {
                const cleanInstruction = nextStepObj.instructions.replace(/<[^>]*>/g, "");
                speakText(`ルートに復帰しました。次は、${cleanInstruction}です`);
            } 

        }
    } catch (error) {
        logMessage(`[致命的エラー]skipToNearestStep内でクラッシュ: ${error.message}`);
    }
}  

/**
 * 現在地が現在のステップの終点に近づいたかチェックし、進行を促す
 */
function checkStepProgression(currentLocation) {
    if (!appState.steps || appState.steps.length === 0) {
        logMessage("ナビゲーションエラー：ステップ情報がありません");
        return;
    }
    
    if (appState.currentStepIndex >= appState.steps.length) {
        if (appState.navigationActive) {
            showCurrentStep();
        }
        return;
    } 

    const step = appState.steps[appState.currentStepIndex];
    if (!step || !step.end_location) {
        logMessage("ステップ終点の位置が取得できません");
        return;
    }

    let endLat, endLng;
    if (typeof step.end_location.lat === 'function') {
        endLat = step.end_location.lat();
        endLng = step.end_location.lng();
    } else {
        endLat = step.end_location.lat;
        endLng = step.end_location.lng;
    }

    if (typeof endLat !== "number" || typeof endLng !== "number") {
        logMessage("ステップ終点の位置が取得できません");
        return;
    }
    
    const distanceToEnd = getDistanceMeters(
        currentLocation.lat, currentLocation.lng,
        endLat, endLng
    );

    const NEXT_STEP_THRESHOLD_M = 20;

    if (distanceToEnd < NEXT_STEP_THRESHOLD_M) {
        logMessage(`== 次のステップへ（終点まで ${distanceToEnd.toFixed(1)} m） ==`);
        nextStep();
    }
}

/**
 * 次のステップに進む（疑似的な移動）
 */
function nextStep() {
    if (!appState.navigationActive) {
        logMessage("ナビが開始されてません");
        return;
    }
    appState.currentStepIndex++;
    showCurrentStep();
}

/**
 * Directions APIの結果を受け取りナビを開始
 * route.check.jsのdesplayRoute()から呼ばれる
 */
function handleRouteForNavigation(route) {
    if (!route || !route.legs || route.legs.length === 0) return;
    const leg = route.legs[0];
    startStepNavigation(leg);
}