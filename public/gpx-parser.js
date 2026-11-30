 /**
  * GPXファイルのテキスト内容を解析
  * @parm {string} gpxText
  * @returns {Array<{lat: number, lon: number, time: Date}>}
  */
 function parseGpx(gpxText) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(gpxText, "text/xml");
    
    //エラーチェック
    if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
        throw new Error("GPXファイル解析エラー");
    }

    const trkpts = xmlDoc.getElementsByTagName('trkpt');
    const points = [];

    for (let i = 0; i < trkpts.length; i++) {
        const point = trkpts[i];
        const lat = parseFloat(point.getAttribute('lat'));
        const lon = parseFloat(point.getAttribute('lon'));

        let timeElement = point.getElementsByTagName('time')[0];
        let time = timeElement ? new Date(timeElement.textContent) : null;
        
        if (!isNaN(lat) && !isNaN(lon) && time) {
            points.push({ lat, lon, time });
        }
    }
    return points;
}




// ============================================
// GPXのtrk・trkseg構造を維持して解析する
// ============================================

function parseGpxTracks(
    gpxText,
    sourceFile = ""
) {

    // ========================================
    // 1. 入力データの確認
    // ========================================

    if (
        typeof gpxText !== "string" ||
        !gpxText.trim()
    ) {

        throw new Error(
            "GPXファイルの内容がありません"
        );

    }

    // ========================================
    // 2. XMLの解析
    // ========================================

    const parser = new DOMParser();

    const xmlDoc = parser.parseFromString(
        gpxText,
        "text/xml"
    );

    if (
        xmlDoc.getElementsByTagNameNS(
            "*",
            "parsererror"
        ).length > 0
    ) {

        throw new Error(
            "GPXファイル解析エラー"
        );

    }

    const root = xmlDoc.documentElement;

    if (!root || root.localName !== "gpx") {

        throw new Error(
            "GPX形式のファイルではありません"
        );

    }

    // ========================================
    // 3. 直接の子要素を取得する関数
    // ========================================

    function getChildrenByName(
        parent,
        name
    ) {

        return Array.from(
            parent.children
        ).filter(

            element =>
                element.localName === name

        );

    }

    // ========================================
    // 4. トラックの取得
    // ========================================

    const trkElements =
        getChildrenByName(root, "trk");

    const tracks = [];

    let totalSegmentCount = 0;

    let totalPointCount = 0;

    let validPointCount = 0;

    let invalidPointCount = 0;

    let emptySegmentCount = 0;

    let emptyTrackCount = 0;

    // ========================================
    // 5. トラックごとの解析
    // ========================================

    for (
        let t = 0;
        t < trkElements.length;
        t++
    ) {

        const trk = trkElements[t];

        const trackIndex = t + 1;

        const nameElement =
            getChildrenByName(
                trk,
                "name"
            )[0];

        const trackName =
            nameElement
                ? nameElement.textContent.trim()
                : "";

        const trksegElements =
            getChildrenByName(
                trk,
                "trkseg"
            );

        const segments = [];

        let trackPointCount = 0;

        // ====================================
        // 6. 連続区間ごとの解析
        // ====================================

        for (
            let s = 0;
            s < trksegElements.length;
            s++
        ) {

            const trkseg =
                trksegElements[s];

            const segmentIndex = s + 1;

            totalSegmentCount++;

            const trkptElements =
                getChildrenByName(
                    trkseg,
                    "trkpt"
                );

            const points = [];

            let segmentInvalidCount = 0;

            // ================================
            // 7. GPS地点の解析
            // ================================

            for (const trkpt of trkptElements) {

                totalPointCount++;

                const latText =
                    trkpt.getAttribute("lat");

                const lonText =
                    trkpt.getAttribute("lon");

                const timeElement =
                    getChildrenByName(
                        trkpt,
                        "time"
                    )[0];

                const timeText =
                    timeElement
                        ? timeElement.textContent.trim()
                        : "";

                // 必須項目の確認
                if (
                    latText === null ||
                    lonText === null ||
                    !latText.trim() ||
                    !lonText.trim() ||
                    !timeText
                ) {

                    invalidPointCount++;

                    segmentInvalidCount++;

                    continue;

                }

                const lat = Number(latText);

                const lon = Number(lonText);

                const time = new Date(timeText);

                const point = {

                    lat,

                    lon,

                    time

                };

                // 既存のGPS地点検証を使用
                if (!createGPSPointKey(point)) {

                    invalidPointCount++;

                    segmentInvalidCount++;

                    continue;

                }

                points.push(point);

                validPointCount++;

                trackPointCount++;

            }

            // ================================
            // 8. 空の区間を確認
            // ================================

            if (points.length === 0) {

                emptySegmentCount++;

                continue;

            }

            // ================================
            // 9. 連続区間を登録
            // ================================

            segments.push({

                segmentIndex,

                pointCount: points.length,

                invalidPointCount:
                    segmentInvalidCount,

                points

            });

        }

        // ====================================
        // 10. 空のトラックを確認
        // ====================================

        if (segments.length === 0) {

            emptyTrackCount++;

            continue;

        }

        // ====================================
        // 11. トラックを登録
        // ====================================

        tracks.push({

            trackIndex,

            trackName,

            sourceFile,

            trackSource: "gpx",

            segmentCount:
                segments.length,

            pointCount:
                trackPointCount,

            segments

        });

    }

    // ========================================
    // 12. 解析結果を返す
    // ========================================

    return {

        sourceFile,

        tracks,

        totalTrackCount:
            trkElements.length,

        validTrackCount:
            tracks.length,

        totalSegmentCount,

        validSegmentCount:
            totalSegmentCount -
            emptySegmentCount,

        totalPointCount,

        validPointCount,

        invalidPointCount,

        emptySegmentCount,

        emptyTrackCount

    };

}
