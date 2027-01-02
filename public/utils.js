//定数
const THRESHOLD_M = 70;
const ROUND_DECIMALS = 5;

//===ユーティリティ関数===
/**
 * ログメッセージをDOMに追加
 *@param {string} message
 */
function logMessage(message) {
   const logDiv = document.getElementById('log');

   if(!logDiv) {
      console.error("ログ要素 #log が見つかりません:", message);
      return;
   }
   const line = document.createElement("div");

   line.textContent = `${new Date().toLocaleTimeString()} - ${message}`;
   
   logDiv.appendChild(line);

   //古すぎるログは削除
   while (logDiv.children.length > 200) {
      logDiv.firstElementChild.remove();
   }

   logDiv.scrollTop = logDiv.scrollHeight;
   
}

/**
  * ハバーサインの公式を使って二点間の距離をメートルで計算する
  * @param {number} lat1
  * @param {number} lon1
  * @param {number} lat2
  * @param {number} lon2
  * @returns {number} 距離（メートル）
  */
function getDistanceMeters(lat1, lon1, lat2, lon2) {
   const R = 6371000;
   const φ1 = lat1 * Math.PI / 180;
    const φ2 = lat2 * Math.PI / 180;
    const Δφ = (lat2 - lat1) * Math.PI / 180;
    const Δλ = (lon2 - lon1) * Math.PI / 180;

    const a = Math.sin(Δφ/2) * Math.sin(Δφ/2) +
              Math.cos(φ1) * Math.cos(φ2) *
              Math.sin(Δλ/2) * Math.sin(Δλ/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));

    return R * c; // メートル
}

/**
 * 点Pから線分ABまでの最短距離をメートルで求める
 * @param {number} pLat 現在地の緯度
 * @param {number} pLon 現在地の経度
 * @param {number} aLat 線分の始点の緯度
 * @param {number} aLon 線分の始点の経度
 * @param {number} bLat 線分の終点の緯度
 * @param {number} bLon 線分の終点の経度
 * @returns {number} 線分までの距離（メートル）
 */
function getDistanceToSegmentMeters(pLat, pLon, aLat, aLon, bLat, bLon) {
   const latScale = 111320;
   const lonScale = 111320 * Math.cos(pLat * Math.PI / 180);

   const ax = (aLon - pLon) * lonScale;
   const ay = (aLat - pLat) * latScale;

   const bx = (bLon - pLon) * lonScale;
   const by = (bLat - pLat) * latScale;

   const abx = bx - ax;
   const aby = by - ay;

   const abLengthSquared = abx * abx + aby * aby;

   if (abLengthSquared === 0) {
      return Math.sqrt(ax * ax + ay * ay);
   }

   let t = -(ax * abx + ay * aby) / abLengthSquared;

   t = Math.max(0, Math.min(1, t));

   const closestX = ax + t * abx;
   const closestY = ay + t * aby;

   return Math.sqrt(closestX * closestX + closestY * closestY);

}

/**
  * 緯度経度を指定桁数で丸める
 * @param {number} num
 * @parm {number} decimals
 * @returns {number} 丸められた数値
 */
function roundToDecimals(num, decimals) {
   const factor = Math.pow(10, decimals);
    return Math.round(num * factor) / factor;
}

const DB_NAME = "CatNaviLogDB";
const STORE_NAME = "locationLogs";

let dbPromise = null;

function openDB() {
   if (dbPromise) {
      return dbPromise;
   }

   dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);

      request.onupgradeneeded = (e) => {
         const db = e.target.result;

         if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(
               STORE_NAME,
               { autoIncrement: true }
            );
         }
      };

      request.onsuccess = (e) => {
         const db = e.target.result;

         db.onversionchange = () => {
            db.close();
            dbPromise = null;
         };
         resolve(db);
      };
      request.onerror = (e) => {
         dbPromise = null;
         reject(e.target.error);
      };
   });
   return dbPromise;
}

let lastSavePos = null;
async function savePointToDB(lat, lon, trackId) {
   if (!trackId) {
      console.warn("走行IDがないため保存を中止しました");
      return;
   }

   //同じ走行内でのみ５ｍの距離制限を適用
   if (lastSavePos && lastSavePos.trackId === trackId) {
      const dist = getDistanceMeters(
         lat, lon, lastSavePos.lat, lastSavePos.lon
      );

      if (dist < 5) return;
   }

   const db = await openDB();

   return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);

      store.put({ 
         lat, 
         lon, 
         time: new Date(), 
         trackId, 
         trackSource: "live", 
         sourceFile: null, 
         gpxTrackIndex: null, 
         gpxSegmentIndex: null, 
         gpxSegmentId: null,
         gpxPointIndex: null
      });

      tx.oncomplete = () => {
         lastSavePos = { lat, lon, trackId };
         resolve();
      };

      tx.onerror = () => {
         reject(tx.error);
      };

      tx.onabort = () => {
         reject(tx.error || new Error("GPS保存が中断されました"));
      };
   });
}

/**
 * GPS地点の重複判定用キーを生成する
 */
function createGPSPointKey(point) {
   const lat = point.lat;
   const lon = point.lon;
   const time = new Date(point.time).getTime();

   if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      !Number.isFinite(time) ||
      point.time == null ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
   ) {
      return null;
   }

   return JSON.stringify([lat, lon, time]);
}

async function bulkSavePoints(points) {
   const db = await openDB();

   //既存のGPSデータを取得
   const existingPoints = await getAllPointsFromDB();

   //登録済みGPS地点のキーを管理
   const existingKeys = new Set();

   for (const p of existingPoints) {
      const key = createGPSPointKey(p);

      if (key !== null) {
         existingKeys.add(key);
      }
   }

   //新規登録する地点
   const newPoints = [];

   let duplicateCount = 0;
   let invalidCount = 0;

   for (const p of points) {
      const key = createGPSPointKey(p);

      //無効なGPS地点を除外
      if (key === null) {
         invalidCount++;
         continue;
      }

      //重複するGPS地点を除外
      if (existingKeys.has(key)) {
         duplicateCount++;
         continue;
      }
      
      //新しい地点だけを追加
      existingKeys.add(key);
      newPoints.push(p);
   }

   console.table({
      "読み込んだGPS地点数": points.length,
      "重複地点数": duplicateCount,
      "無効地点数": invalidCount,
      "新規保存地点数": newPoints.length
   });

   logMessage(`重複地点：${duplicateCount}地点`);
   logMessage(`無効地点：${invalidCount}地点`);
   logMessage(`新規保存対象：${newPoints.length}地点`);

   if (newPoints.length === 0) {
      logMessage("新しく保存するGPS地点はありません");
      return {
         inputCount: points.length,
         savedCount: 0,
         duplicateCount: duplicateCount,
         invalidCount: invalidCount
      };
   }

   //スマホでも安定するように分割して保存
   const BATCH_SIZE = 200;

   for (let i = 0; i < newPoints.length; i+=BATCH_SIZE) {
      const batch = newPoints.slice(i, i + BATCH_SIZE);

      await new Promise((resolve, reject) => {
         const tx = db.transaction(STORE_NAME, "readwrite");
         const store = tx.objectStore(STORE_NAME);

         for (const p of batch) {
            store.put({
               lat: p.lat,
               lon: p.lon,
               time: p.time,
               trackId: p.trackId,
               trackSource: p.trackSource || "unknown",
               sourceFile: p.sourceFile ?? null,
               gpxTrackIndex: p.gpxTrackIndex ?? null,
               gpxSegmentIndex: p.gpxSegmentIndex ?? null,
               gpxSegmentId: p.gpxSegmentId ?? null,
               gpxPointIndex: p.gpxPointIndex ?? null
            });
         }
         tx.oncomplete = () => resolve();

         tx.onerror = () => {
            reject(tx.error || new Error("IndexDB保存エラー"));
         };

         tx.onabort = () => {
            reject(tx.error || new Error("IndexDB保存が中断されました"));
         };
      });

      logMessage(`保存中：${Math.min(i + BATCH_SIZE, newPoints.length)} / ${newPoints.length}地点`);
   }
   logMessage(`${newPoints.length}地点のDB保存が完了しました`);

   return {
      inputCount: points.length,
      savedCount: newPoints.length,
      duplicateCount: duplicateCount,
      invalidCount: invalidCount
   };
}

async function getAllPointsFromDB() {
   const db = await openDB();
   return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const request = store.getAll();

      tx.oncomplete = () => {
         resolve(request.result);
      };

      tx.onerror = () => {
         reject(tx.error || new Error("DB読み込みエラー"));
      };

      tx.onabort = () => {
         reject(tx.error || new Error("DB読み込みが中断されました"));
      };
   });
}

/**
 * ナビ専用パネルの表示を更新する
 * @param {string} instruction 案内文（「右折です」など）
 * @param {string} distance 距離
 * @param {string} bgColor パネルの背景色
 */
function updateNavDisplay(instruction, distance = "", bgColor = "#333") {
   const panel = document.getElementById('nav-panel');
   const insText = document.getElementById('nav-instruction');
   const distText = document.getElementById('nav-distance');

   if (panel) {
      panel.style.display = 'block';
      panel.style.background = bgColor;
   }
   if (insText) {
      insText.innerHTML = instruction;
   }
   if (distText) {
      distText.innerHTML = distance;
   }
}

/**
 * テキストで音声を読み上げる
 * @param {string} text 読み上げるテキスト
 */
function speakText (text, force = false) {
   //よく通る区間では音声案内をしない
   if (appState.guidancePaused && !force) {
      return;
   }
   
   if (!('speechSynthesis' in window)) {
      console.warn("このブラウザは音声合成をサポートしてません");
      return;
   }

   window.speechSynthesis.cancel();

   const uttr = new SpeechSynthesisUtterance(text);
   uttr.lang = 'ja-JP';
   uttr.rate = 1.0;
   uttr.pitch = 1.0;

   window.speechSynthesis.speak(uttr);

   uttr.onstart = () => {
      logMessage(`音声案内開始：${text}`);
   }

   uttr.onerror = (event) => {
      logMessage(`音声案内エラー：${event.error}`);
   }
}

async function exportLocationLogs() {
   try {
      const points = await getAllPointsFromDB();

      if (points.length === 0) {
         logMessage("バックアップするデータがありません");
         return;
      }
      const json = JSON.stringify(points, null, 2);
      const blob = new Blob([json], {
         type: "application/json"
      });

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");

      a.href = url;
      a.download = `gps-backup-${new Date().toISOString().slice(0, 10)}.json`;

      document.body.appendChild(a);
      a.click();
      a.remove();

      setTimeout(() => URL.revokeObjectURL(url), 1000);

      logMessage(`${points.length}地点のバックアップを作成しました`);
   } catch (error) {
      console.error("バックアップエラー：", error);
      logMessage(`バックアップ失敗: ${error.message}`);
   }
}

//JSONバックアップの検証
function validateLocationBackup(points) {
   if (!Array.isArray(points) || points.length === 0) {
      throw new Error("有効なGPSデータの配列ではありません");
   }

   const keys = new Set();
   const trackIds = new Set();
   
   let invalidCount = 0;
   let duplicateCount = 0;
   let noIdCount = 0;

   for (const p of points) {
      if (!p || typeof p !== "object" || Array.isArray(p)) {
         invalidCount++;
         continue;
      }

      const key = createGPSPointKey(p);
      
      if (key === null) {
         invalidCount++;
         continue;
      }

      if (keys.has(key)) {
         duplicateCount++;
      }

      keys.add(key);

      if (typeof p.trackId === "string" && p.trackId.trim()) {
         trackIds.add(p.trackId);
      } else {
         noIdCount++;
      }
   }

   return {
      totalCount: points.length,
      invalidCount,
      duplicateCount,
      noIdCount,
      trackCount: trackIds.size,
      uniqueCount: keys.size
   };
}

//GPSデータの置き換え（復元専用）
async function replaceLocationLogs(points, expectedCurrentPoints) {
   const validation =  validateLocationBackup(points);

   if (validation.invalidCount !== 0) {
      throw new Error("無効なGPS地点が含まれています");
   }

   if (!Array.isArray(expectedCurrentPoints)) {
      throw new Error("置き換え前の確認データがありません");
   }

   if (appState.navigationActive || appState.watchId !== null || appState.currentTrackId !== null) {
      throw new Error("走行履歴を終了してから実行してください");
   }

   const db = await openDB();

   return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      
      const store = tx.objectStore(STORE_NAME);

      let failure = null;

      tx.oncomplete = () => {
         lastSavePos = null;
         resolve(points.length);
      };

      tx.onabort = () => {
         reject(
            failure || tx.error || new Error("復元処理が中断されました")
         );
      };

      //バックアップ後にDBが変更されてないか確認
      const currentRequest = store.getAll();

      currentRequest.onsuccess = () => {
         try {
            const currentPoints = currentRequest.result;

            if ( JSON.stringify(currentPoints) !== JSON.stringify(expectedCurrentPoints)){
               throw new Error("バックアップ後にDBが変更されました");
            }

            //現在のデータを削除
            store.clear();

            //JSON内の全項目を維持して登録
            for (const p of points) {
               store.add({ ...p });
            }

            //同じトランザクション内で保存結果を確認
            const verifyRequest = store.getAll();

            verifyRequest.onsuccess = () => {
               try {
                  if (JSON.stringify(verifyRequest.result) !== JSON.stringify(points)) {
                     throw new Error("復元後のデータが一致しません");
                  }
               } catch(error) {
                  failure = error;
                  tx.abort();
               }
            };
         } catch(error) {
            failure = error;
            tx.abort();
         }
      };
   })
}