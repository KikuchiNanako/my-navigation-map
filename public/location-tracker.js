/**
  * プレース名から座標を取得する
  * @param {string} PlaceName
  * @returns {Promise<{lat: number, lng: number} | null>}
  */
function getCoordinatesFromPlace(placeName) {
    return new Promise((resolve) => {
        const geocoder = new google.maps.Geocoder();
        geocoder.geocode({ address: placeName }, (results, status) => {
            if (status === google.maps.GeocoderStatus.OK && results.length > 0) {
                const location = results[0].geometry.location;
            const address = results[0].formatted_address;
            logMessage(`Google Geocoding success: ${address}`);
            resolve({ lat: location.lat(), lng: location.lng() });
            } else {
                logMessage(`Geocoding miss: '${placeName}'の座標が見つかりませんでした (${status})`);
                resolve(null);
            } 
        });
    });
}

/**
  * ブラウザのGoolocationAPIで現在地を取得
  * @returns {Promise<{lat: number, lng: number} | null>}
  */
function getApproximateLocation() {
    return new Promise((resolve) => {
        if (!navigator.geolocation) {
            logMessage("ブラウザがGeolocationをサポートしてません");
            return resolve(null);
        }

        navigator.geolocation.getCurrentPosition(
            (position) => {
                const lat = position.coords.latitude;
                const lng = position.coords.longitude;
                logMessage(`Geolocation success: 緯度=${lat.toFixed(5)}, 経度=${lng.toFixed(5)}`);
                resolve({ lat, lng });
            },
            (error) => {
                logMessage(`Geolocation error: ${error.message}. (コード: ${error.code})`);
                resolve(null);
            },
            {
                enableHighAccuracy: true,
                timeout: 15000,
                maximumAge: 0
            }
        );
    });
}

/**
  * Google Geolocation APIを使って位置を取得する
  * @returns {promise<{lat: number, lng: number} | null>}
  */
 
async function getGoogleGeolocation() {

    const apiKey = window.MAPS_API_KEY;

    if (!apiKey) {
        logMessage("エラー：APIキーが利用できません");
        return null;
    }

    try {
        const response = await fetch(
            `https://www.googleapis.com/geolocation/v1/geolocate?key=${apiKey}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json"},
                body: JSON.stringify({})
            }
        );

        const data = await response.json();

        if (response.status !== 200) {
            logMessage(`Google GeolocationAPI request failed: Status=${response.status}, Error=${data.error ? data.error.message : 'Unknown'}`);
            return null;
        }

        if (data && data.location) {
            logMessage(`Google GeolocationAPI success: 緯度=${data.location.lat}, 経度=${data.location.lng}`);
            return { lat: data.location.lat, lng: data.location.lng };
        } else {
            logMessage("Google GeolocationAPI error: レスポンスにlocationがありません");
            return null;
        }
    } catch (err) {
        logMessage("Google GeolocationAPI 通信エラー: " + err);
        return null;
    }
}

/**
 * 位置情報を取得する（Google APIの順で試す）
 * @returns {promise<{lat: number, lng: number} | null>}
 */
async function getHybridLocation() {
    logMessage("位置情報取得")

    const browserLocation = await getApproximateLocation();
    if (browserLocation) {
        logMessage("ブラウザのGeolocationで位置情報を取得しました");
        return browserLocation;
    }

    const googleLocation = await getGoogleGeolocation();
    if (googleLocation) {
        return googleLocation;
    }

    logMessage("すべての方法で位置情報取得に失敗しました");
    return null;
}

/**
  * 現在地と目的地からルートを計算し、地図に描画する
  */
async function requestRouteDrawing(forcedOrigin) {
    logMessage("ルート描画を開始します");

    try {
        const destinationInput = document.getElementById('destinationInput');
    
        if (!destinationInput) {
            logMessage("致命的エラー:目的地を入力してください");
            appState.isRerouting = false;
            return;
        }

        const destinationPlace = destinationInput.value.trim();
        if (!destinationPlace) {
            logMessage("エラー：目的地を入力してください");
            appState.isRerouting = false;
            return;        
        }

        let originLatLon;

        if (forcedOrigin && typeof forcedOrigin.lat === 'number' && typeof forcedOrigin.lng === 'number') {
            originLatLon = forcedOrigin;
        } else {
            originLatLon = await getHybridLocation();
        }

        if (!originLatLon) {
            logMessage("エラー：現在地を取得できません");
            appState.isRerouting = false;
            return;
        }

        //ルートを計算して描画し、完了を待つ
        const routeSuccess = await displayRoute(originLatLon, destinationPlace);

        if (!routeSuccess) {
            logMessage("ルート検索に失敗したため、ナビを再開しません");
            appState.isRerouting = false;
            return;
        }

        logMessage("ルート描画が完了しました");

        updateCurrentLocationMarker(originLatLon, 0, false);
        
        document.getElementById('routestartButton').style.display = 'block';
        document.getElementById('startButton').style.display = 'none';
        document.getElementById('stopButton').style.display = 'none';

        if (appState.isRerouting) {
            logMessage("自動でナビゲーションを再開します");
            appState.selectedRouteIndex = 0;
            startNavigation();
        }
    } catch (e) {
        logMessage(`**致命的エラー発生(requestRouteDrawing) :** ${e.name}: ${e.message}`);
        console.error("ルート描画中のキャッチされたエラー", e);

        appState.isRerouting = false;
    }
    
}

/**
  * 現在地の監視を開始する
  * 既に監視中なら何もしない
  */
function startLocationTracking() {
    if (!navigator.geolocation) {
        logMessage("このブラウザでは位置情報を利用できません");
        return;
    }

    if (appState.watchId !== null) {
        return;
    }

    appState.watchId = navigator.geolocation.watchPosition(
        (position) => {
            onPositionUpdate(position).catch(error => {
                logMessage(`現在地更新エラー：${error.message}`);
                console.error(error);
            });
        },
        (error) => {
            logMessage(`位置情報監視エラー: ${error.message}`);
        },
        
        {
            enableHighAccuracy: true,
            timeout: 5000,
            maximumAge: 0
        }
    );
    logMessage("現在地の監視を開始しました");
}

/**
 * 現在地監視を開始し、ナビゲーションのコアロジックを駆動する
 */
async function startNavigation() {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        try {
            const permission = await DeviceOrientationEvent.requestPermission();
            if (permission === 'granted') {
                window.addEventListener('deviceorientation', updateHeadingHandler, true);
                logMessage("向きセンサーの権限を取得しました");
            } else {
                logMessage("方向情報の取得が拒否されました");
            }
        } catch (e) {
            logMessage("方向情報の権限リクエスト中にエラーが発生しました");
        }
    } else {
            const eventname = ('ondeviceorientationabsolute' in window) ? 'deviceorientationabsolute' : 'deviceorientation';
            window.addEventListener(eventname, updateHeadingHandler, true);
            logMessage("向きセンサーを開始しました");
    }


    if (!appState.lastDirectionsResponse) {
        logMessage("エラー：事前にルートを描画してください");
        return;
    }

    const response = appState.lastDirectionsResponse;
    const activeRouteIndex = appState.selectedRouteIndex || 0;

    if (!response.routes || response.routes.length <= activeRouteIndex) {
        logMessage("エラー：ルート情報がありません");
        return;
    }

    const route = response.routes[activeRouteIndex];
    if (!route.legs || route.legs.length === 0) {
        logMessage("ナビ開始エラー：ルートにレッグ情報がありません");
        return;
    }

    const isResuming = (appState.currentStepIndex > 0);
    logMessage(isResuming ? "ナビゲーションを再開します" : "ナビゲーションを開始します");

    //ナビ開始時・リルート時の予定時刻を更新
    if (!appState.currentTrackId || appState.isRerouting) {
        updateArrivalTime(route);
    }
    //走行IDがまだない場合だけ新しく作る
    if (!appState.currentTrackId) {
        appState.currentTrackId = crypto.randomUUID();
        logMessage(`新しい走行IDを発効しました： ${appState.currentTrackId}`);
    }

    appState.navigationActive = true;
    document.body.classList.add("navigation-active");
    
    closeMapBottomPanel();

    appState.isUserInteracting = false;
    //logMessage("ナビゲーションを開始します")

    //ナビ開始時の習熟経路内外判定
    if (!appState.isRerouting) {
        const hasLocation = Number.isFinite(appState.targetLat) && Number.isFinite(appState.targetLng);

        appState.guidancePaused = hasLocation &&
            !isOutsideRoute(appState.targetLat, appState.targetLng);

        resetStableRouteStatus(
            hasLocation ? !appState.guidancePaused: null
        );
    }
    startStepNavigation(route.legs[0], isResuming, !appState.isRerouting);

    startLocationTracking();
        
    document.getElementById('routestartButton').style.display = 'none';
    document.getElementById('startButton').style.display = 'none';
    document.getElementById('stopButton').style.display = 'block';

}

/**
 * Geolocation 監視を停止し、ナビゲーション状態をリセットする
 */
function stopNavigation() {
    if (appState.watchId !== null) {
        navigator.geolocation.clearWatch(appState.watchId);
        appState.watchId = null;
        logMessage("ブラウザの監視を停止しました");
    }

    //ナビゲーション状態をリセット
    appState.navigationActive = false;
    document.body.classList.remove("navigation-active");
    logMessage("ナビゲーション案内を停止しました");

    //ボタンの表示を切り替える
    document.getElementById('routestartButton').style.display = 'none';
    document.getElementById('startButton').style.display = 'block';
    document.getElementById('stopButton').style.display = 'none';
}

/**
 * 走行を完全に終了し、走行IDを解除する
 */
function finishCurrentTrack() {
    const finishedTrackId = appState.currentTrackId;

    //現在地の監視を停止
    if (appState.watchId !== null) {
        navigator.geolocation.clearWatch(appState.watchId);
        appState.watchId = null;
    }

    //ナビゲーション状態をリセット
    appState.navigationActive = false;
    document.body.classList.remove("navigation-active");
    appState.guidancePaused = false;
    appState.isRerouting = false;

    //走行IDを解除
    appState.currentTrackId = null;

    //音声案内を停止
    if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
    }

    if (finishedTrackId) {
        logMessage(`走行履歴を終了しました：${finishedTrackId}`);
    }

    //走行修了時は到着予定時刻を消す
    updateArrivalTime(null);
}

/**
 * 位置情報が更新されるたびに実行されるナビゲーションのコアロジック
 * @param {GeolocationPosition} position
 */
async function onPositionUpdate(position) {
    const currentLatLon = {
        lat: position.coords.latitude,
        lng: position.coords.longitude
    };

    logMessage("GPS位置情報を受信しました");

    //GPS更新の確認用ログ
    logMessage(`GPS更新：制度${Math.round(position.coords.accuracy)}m`);

    //現在地マーカーを先に更新
    updateCurrentLocationMarker(currentLatLon, appState.lastHeading || 0);


    if (appState.navigationActive && appState.currentTrackId) {
        savePointToDB(
            currentLatLon.lat,
            currentLatLon.lng,
            appState.currentTrackId
        ).catch(error => {
            console.error("GPS保存エラー", error);
            logMessage(`GPS保存エラー」${error.message}`);
        });
    }

    //GPSの位置から一時的な判定を取得
    const rawIsOutside = isOutsideRoute(
        currentLatLon.lat,
        currentLatLon.lng
    );

    //経路外かどうかを判定
    const isOutside = getStableRouteStatus(rawIsOutside);

    //よく通る区間に応じてナビ案内を切り替える
    if (appState.navigationActive) {
        if (!isOutside && !appState.guidancePaused) {
            appState.guidancePaused = true;

            //再生中の音声も停止する
            if (`speechSynthesis` in window) {
                window.speechSynthesis.cancel();
            }

            logMessage("よく通る区間に入りました。ナビ案内を一時停止します");
        } else if (isOutside && appState.guidancePaused) {
            appState.guidancePaused = false;
            logMessage("よく通る区間を外れました。ナビ案内を再開します");

            //現在のステップの案内を読み上げる
            const currentStep = appState.steps?.[appState.currentStepIndex];

            if (currentStep && typeof speakText === 'function') {
                const instruction = (currentStep.instructions || "").replace(/<[^>]*>/g, "");

                if (instruction) {
                    speakText(`ナビ案内を再開します。${instruction}`);
                }
            }            
        }
    }

    const statusLabel = document.getElementById('statusLabel');
    if (statusLabel) {
        if (isOutside) {
            statusLabel.innerText = "状態：【経路外】ナビ案内を開始します";
            statusLabel.style.color = "red";
        } else {
            statusLabel.innerText = "状態:【経路内】";
            statusLabel.style.color = "green";
        }
    }

    //判定結果に応じて色を決める
    //updateCurrentLocationMarker(currentLatLon, 0, isOutside);

    if (appState.navigationActive) {
        skipToNearestStep(currentLatLon);

        updateFineGrainedRouteColor(currentLatLon, appState.currentStepIndex);
        
        logMessage(`リルート状態：${appState.isRerouting}`);

        if (!appState.isRerouting) {
            checkStepProgression(currentLatLon);
            updateRemainingDistance(currentLatLon);
        }
    } else {
        if (isOutside) {
            updateNavDisplay("経路外です", "ナビ開始を押すと案内します", "#333");
        } else {
            updateNavDisplay(
            "<span style='color: #81c784;'>既知のルート（案内停止中）</span>",
            "知っている道です。ルートを外れると案内を再開します",
            "#1a261a"
            );
        }
    }
    
}

/**
 * 位置と向きを毎フレーム滑らかに近づけるアニメーションループ
 */
function animateMarker() {
    appState.markerAnimationId = null;

    if (!appState.currentLocationMarker || appState.targetLat === null || appState.targetLng === null) {
        appState.markerAnimationId = null;
        return;
    }

    //初回実行時の初期化
    if (appState.currentDisplayedLat === null) appState.currentDisplayedLat = appState.targetLat;
    if (appState.currentDisplayedLng === null) appState.currentDisplayedLng = appState.targetLng;

    if (appState.currentDisplayedHeading === null || typeof appState.currentDisplayedHeading !== 'number' || isNaN(appState.currentDisplayedHeading)) {
        appState.currentDisplayedHeading = (appState.targetHeading !== null && typeof appState.targetHeading === 'number' && !isNaN(appState.targetHeading)) ? appState.targetHeading : 0;
    }

    //位置の補完（線形補完: Lerp）
    const posRatio = 0.1;
    appState.currentDisplayedLat += (appState.targetLat - appState.currentDisplayedLat) * posRatio;
    appState.currentDisplayedLng += (appState.targetLng - appState.currentDisplayedLng) * posRatio;

    const newPos = new google.maps.LatLng(appState.currentDisplayedLat, appState.currentDisplayedLng);
    appState.currentLocationMarker.setPosition(newPos);

    //向きの補完
    if (appState.targetHeading !== null && typeof appState.targetHeading === 'number' && !isNaN(appState.targetHeading)) {
        let diff = appState.targetHeading - appState.currentDisplayedHeading;
        while (diff < -180) diff += 360;
        while (diff > 180) diff -= 360;

        const headingRatio = 0.15;
        appState.currentDisplayedHeading += diff * headingRatio;

        if (typeof appState.currentDisplayedHeading === 'number' && !isNaN(appState.currentDisplayedHeading)) {
            const icon = appState.currentLocationMarker.getIcon();
            if (icon) {
                icon.rotation = appState.currentDisplayedHeading;
                appState.currentLocationMarker.setIcon(icon);
            }       

            if (appState.map && typeof appState.map.setHeading === 'function' && appState.navigationActive && !appState.isUserInteracting) {
                appState.map.moveCamera({
                    center: newPos,
                    zoom: 16
                });
            }
        }
    } else {
        if (appState.map && typeof appState.map.moveCamera === 'function' && appState.navigationActive && !appState.isUserInteracting) {
            appState.map.moveCamera({
                center: newPos,
                zoom: 16
            });
        }
    }

    appState.markerAnimationId = requestAnimationFrame(animateMarker);
}

/**
  * 現在地マーカーを更新し、向きを反映させる
  * @param {object} currentLatLon -{lat, lng}
  * @param {number} heading -向き （０～３６０度）
  * @param {boolean} isOutside - 経路外かどうか
  */
function updateCurrentLocationMarker(currentLatLon, heading = 0, isOutside = false) {
    const currentMap = appState.map;
    if (!currentMap) return;

    const validHeading = (heading !== null && typeof heading === 'number' && !isNaN(heading)) ? heading : 0;

    appState.targetLat = (currentLatLon && typeof currentLatLon.lat === 'number') ? currentLatLon.lat : null;
    appState.targetLng = (currentLatLon && typeof currentLatLon.lng === 'number') ? currentLatLon.lng: null;
    appState.targetHeading = (heading !== null && !isNaN(heading)) ? heading : null;
    
    if (appState.targetLat === null || appState.targetLng === null || isNaN(appState.targetLat) || isNaN(appState.targetLng)) {
        return;
    }

    if (!appState.currentLocationMarker) {
        appState.currentDisplayedLat = appState.targetLat;
        appState.currentDisplayedLng = appState.targetLng;
        appState.currentDisplayedHeading = validHeading;

        appState.currentLocationMarker = new google.maps.Marker({
            position: currentLatLon,
            map: currentMap,
            title: '現在地',
            icon: {
                path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
                scale: 6,
                fillColor: "#4285F4",
                fillOpacity: 1,
                strokeColor: "#FFFFFF",
                strokeWeight: 2,
                rotation: appState.currentDisplayedHeading,
                anchor: new google.maps.Point(0, 0)
            }
        });
        logMessage("現在地マーカーを作成しました");
    } 

    //アニメーションが動いていなければ起動
    if (appState.markerAnimationId === null) {
        appState.markerAnimationId = requestAnimationFrame(animateMarker);
    }    
    
}

/**
 * 実際にマーカーを回転させる処理
 */
function updateHeadingHandler(event) {
    let heading = null;

    if (event.webkitCompassHeading) {
        heading = event.webkitCompassHeading;
    } else if (event.absolute && event.alpha !== null) {
        heading = 360 - event.alpha;
    } 

    if (heading !== null) {
        const alpha = 0.2;

        const currentLastHeading = appState.lastHeading || 0;
        let filteredHeading = currentLastHeading * (1 - alpha) + heading * alpha;
        appState.lastHeading = filteredHeading;

        if (appState.currentLocationMarker) {
            const icon = appState.currentLocationMarker.getIcon();
            if (icon) {
                icon.rotation = filteredHeading;
                appState.currentLocationMarker.setIcon(icon);
            }

            if (appState.map && typeof appState.map.setHeading === 'function' && appState.navigationActive && !appState.isUserInteracting) {
                appState.map.setHeading(filteredHeading);
            }
        }
    }
}

function resumeAutoFollow() {
        appState.isUserInteracting = false;

        logMessage("自動追従を再開");

        if (appState.currentLocationMarker) {
            const pos = appState.currentLocationMarker.getPosition();

            appState.map.moveCamera({
                center: pos,
                heading: appState.lastHeading || 0,
                tilt: 0,
                zoom: 17
            });
        }
    }
