/* WebGIS 3D Argodadi — Interactive Filter, Extrusion & Live Dashboard Controller */
(function () {
  "use strict";

  Q3D.Config.localMode = true;

  var app = Q3D.application;
  var gui = Q3D.gui;
  // Expose globally because data/index/scene.js invokes global app.loadData(...)
  window.app = app;
  window.gui = gui;

  var state = {
    features: [],       // enriched feature records
    filtered: [],       // currently matched records
    totalHa: 0,
    gq: "ALL",
    search: "",
    gname: "",
    qname: "",
    minHa: null,
    maxHa: null,
    unmatchedMode: "dim",     // "dim" | "hide"
    extrusionMode: "uniform", // "uniform" | "change" | "hierarchy"
    polyOpacity: 0.75,
    demOpacity: 1.0,
    selectedIdx: null,
    lastClickPoint: null,
    polyLayer: null,
    demLayer: null,
    dimMaterial: null,
    theme: "light"
  };

  var $ = function (id) { return document.getElementById(id); };

  function fmtNum(val, decimals) {
    return Number(val || 0).toLocaleString("id-ID", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  }

  function parseAreaM2(raw) {
    if (typeof raw === "number") return raw;
    if (!raw) return 0;
    return parseFloat(String(raw).replace(/\./g, "").replace(",", ".")) || 0;
  }

  function colorIntToHex(c) {
    if (c === undefined || c === null) return "#64748b";
    return "#" + ("000000" + Number(c).toString(16)).slice(-6);
  }

  // Classify extrusion factor for "hierarchy" mode
  function getHierarchyFactor(qname) {
    var n = (qname || "").toLowerCase();
    if (/sungai|danau|embung|waduk|jalan|saluran/.test(n)) return 1.0;
    if (/sawah|kebun|tegalan|ladang|semak|padang|rumput|kosong|clearing|hutan/.test(n)) return 1.05;
    if (/lapangan|makam|parkir|taman/.test(n)) return 1.15;
    if (/kampung|perumahan|pemukiman/.test(n)) return 1.45;
    if (/industri|pabrik|gedung|hotel|kantor|sekolah|rumah sakit|toko|warung|resto|cafe|campuran|gereja|masjid|instalasi/.test(n)) return 1.95;
    return 1.2;
  }

  function getExtrusionFactor(rec, mode) {
    if (mode === "uniform") return 1.0;
    if (mode === "change") {
      return rec.gq === "Berubah" ? 1.85 : 1.0;
    }
    if (mode === "hierarchy") {
      return getHierarchyFactor(rec.qname);
    }
    return 1.0;
  }

  function getThemeCanvasColor(theme) {
    return theme === "dark" ? 0x0f1216 : 0xeceff2;
  }

  function setCanvasBackground(theme) {
    if (!app.renderer) return;
    app.renderer.setClearColor(getThemeCanvasColor(theme), 1);
    app.render();
  }

  // Initialize Three.js / Qgis2threejs viewer
  var container = $("view");
  app.init(container);
  setCanvasBackground(state.theme);

  // Hook gui.popup.show so Measure Distance renders cleanly in #measure-banner
  var _origPopupShow = gui.popup.show;
  gui.popup.show = function (html, title, modal, uncloseable) {
    if (app.measure && app.measure.isActive && typeof html === "string") {
      var tmp = document.createElement("div");
      tmp.innerHTML = html;
      var txt = (tmp.textContent || "").replace(/\s+/g, " ").trim();
      var banner = $("measure-banner");
      if (banner) {
        var span = banner.querySelector("span");
        if (span && txt) span.textContent = "Ukur Jarak: " + txt;
        banner.classList.remove("hidden");
      }
      return;
    }
    if (_origPopupShow) _origPopupShow.call(gui.popup, html, title, modal, uncloseable);
  };

  // Override Qgis2threejs default query popup with our custom Inspector Card
  gui.showQueryResult = function (point, layer, obj) {
    if (!layer || !obj) return;
    if (layer.id === 0 && obj.userData && obj.userData.featureIdx !== undefined) {
      state.lastClickPoint = point;
      showInspector(obj.userData.featureIdx, point);
    } else if (layer.id === 1 && point) {
      // Clicked on DEM terrain
      var pt = app.scene.toMapCoordinates(point);
      $("insp-swatch").style.background = "#94a3b8";
      var badge = $("insp-gq-badge");
      badge.textContent = "Terrain / DEM";
      badge.className = "status-badge stable";
      $("insp-title").textContent = layer.properties.name;
      $("insp-transition").classList.add("hidden");
      $("insp-area-ha").textContent = "—";
      $("insp-area-m2").textContent = "Permukaan dasar";
      $("insp-code").textContent = "Grid 201×201";
      $("insp-code-old").textContent = "UTM 49S";
      $("insp-admin").textContent = "Argodadi, Sedayu";
      $("insp-kab").textContent = "Kab. Bantul";
      $("insp-coords").textContent = fmtNum(pt.x, 1) + ", " + fmtNum(pt.y, 1);
      $("insp-z").textContent = "Nilai Z: " + fmtNum(pt.z, 2);
      state.selectedIdx = null;
      state.lastClickPoint = point;
      $("inspector-card").classList.remove("hidden");
    }
  };

  function showInspector(fidx, point) {
    var rec = state.features[fidx];
    if (!rec) return;
    state.selectedIdx = fidx;

    $("insp-swatch").style.background = rec.color;
    var badge = $("insp-gq-badge");
    badge.textContent = rec.gq;
    badge.className = "status-badge " + (rec.gq === "Berubah" ? "change" : "stable");

    $("insp-title").textContent = rec.qname;

    var transEl = $("insp-transition");
    if (rec.gq === "Berubah") {
      transEl.innerHTML = "<strong>Transisi:</strong> " + escapeHtml(rec.gname) + " <span class='trans-arrow'>&rarr;</span> " + escapeHtml(rec.qname);
      transEl.classList.remove("hidden");
    } else {
      transEl.classList.add("hidden");
    }

    $("insp-area-ha").textContent = fmtNum(rec.areaHa, 2) + " ha";
    $("insp-area-m2").textContent = fmtNum(rec.areaM2, 0) + " m² · " + rec.polyCount + " poligon";
    $("insp-code").textContent = rec.ptnidri || "—";
    $("insp-code-old").textContent = "Awal: " + (rec.ptnidri1 || "—");
    $("insp-admin").textContent = rec.wadmkd + ", " + rec.wadmkc;
    $("insp-kab").textContent = "Kab. " + rec.wadmkk + " · " + rec.pdate;

    if (point) {
      var mp = app.scene.toMapCoordinates(point);
      $("insp-coords").textContent = fmtNum(mp.x, 1) + ", " + fmtNum(mp.y, 1);
      $("insp-z").textContent = "Elevasi Z: " + fmtNum(mp.z, 2);
    } else {
      var box = getFeatureBox(rec);
      if (box && !box.isEmpty()) {
        var c = box.getCenter(new THREE.Vector3());
        var mp2 = app.scene.toMapCoordinates(c);
        $("insp-coords").textContent = fmtNum(mp2.x, 1) + ", " + fmtNum(mp2.y, 1);
        $("insp-z").textContent = "Pusat fitur";
      }
    }

    $("inspector-card").classList.remove("hidden");
    highlightSelectedInList();
  }

  function escapeHtml(str) {
    return String(str || "").replace(/[&<>"']/g, function (m) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m];
    });
  }

  function getFeatureBox(rec) {
    if (!rec || !rec.obj) return null;
    var box = new THREE.Box3();
    box.setFromObject(rec.obj);
    return box;
  }

  function zoomToBox(box) {
    if (!box || box.isEmpty()) return;
    var center = box.getCenter(new THREE.Vector3());
    var size = box.getSize(new THREE.Vector3());
    var maxDim = Math.max(size.x, size.y, size.z, 250);
    var dist = maxDim * 1.45;
    app.camera.position.set(center.x, center.y - dist * 0.72, center.z + dist * 0.68);
    app.controls.target.copy(center);
    app.camera.lookAt(center);
    app.updateControlsAndRender();
  }

  function selectAndFocusFeature(fidx, shouldZoom) {
    var rec = state.features[fidx];
    if (!rec) return;
    if (rec.obj) {
      // Ensure visible if currently hidden
      if (!rec.obj.visible) rec.obj.visible = true;
      app.highlightFeature(rec.obj);
      app.render();
    }
    showInspector(fidx, null);
    if (shouldZoom) {
      zoomToBox(getFeatureBox(rec));
    }
  }

  // Apply extrusion heights to all features
  function applyExtrusion() {
    state.features.forEach(function (rec) {
      var factor = getExtrusionFactor(rec, state.extrusionMode);
      rec.meshes.forEach(function (mesh) {
        mesh.scale.z = factor;
      });
    });
    if (state.selectedIdx !== null && state.features[state.selectedIdx]) {
      app.highlightFeature(state.features[state.selectedIdx].obj);
    }
    app.render();
  }

  // Apply filter criteria to 3D polygons & update all UI views
  function applyFilters() {
    var q = state.search.trim().toLowerCase();
    var matched = [];

    state.features.forEach(function (rec) {
      var ok = true;
      if (state.gq !== "ALL" && rec.gq !== state.gq) ok = false;
      if (ok && state.gname && rec.gname !== state.gname) ok = false;
      if (ok && state.qname && rec.qname !== state.qname) ok = false;
      if (ok && state.minHa !== null && rec.areaHa < state.minHa) ok = false;
      if (ok && state.maxHa !== null && rec.areaHa > state.maxHa) ok = false;
      if (ok && q) {
        if (rec.searchBlob.indexOf(q) === -1) ok = false;
      }

      rec.matched = ok;
      if (ok) matched.push(rec);

      // Update 3D mesh visibility / material
      if (rec.obj) {
        if (ok) {
          rec.obj.visible = true;
          rec.meshes.forEach(function (m) {
            if (m.userData._origMtl) m.material = m.userData._origMtl;
          });
        } else {
          if (state.unmatchedMode === "hide") {
            rec.obj.visible = false;
          } else {
            rec.obj.visible = true;
            rec.meshes.forEach(function (m) {
              m.material = state.dimMaterial;
            });
          }
        }
      }
    });

    state.filtered = matched;
    app.render();

    updateStatusBanner();
    renderFilteredList();
    renderDashboard();
    renderLegend();
    if (!$("analytics-modal").classList.contains("hidden")) {
      renderModalContent();
    }
  }

  function isFilterActive() {
    return (
      state.gq !== "ALL" ||
      state.search.trim() !== "" ||
      state.gname !== "" ||
      state.qname !== "" ||
      state.minHa !== null ||
      state.maxHa !== null
    );
  }

  function updateStatusBanner() {
    var sumHa = state.filtered.reduce(function (a, r) { return a + r.areaHa; }, 0);
    var active = isFilterActive();
    var el = $("live-status");
    el.classList.toggle("filtered", active);
    $("status-text").textContent =
      state.filtered.length + " / " + state.features.length + " fitur · " + fmtNum(sumHa, 2) + " ha";
    $("dash-scope").textContent = active
      ? "Subset filter aktif (" + state.filtered.length + " dari " + state.features.length + " fitur)"
      : "Seluruh Kalurahan Argodadi";
  }

  function renderFilteredList() {
    var box = $("filtered-list");
    $("result-list-count").textContent = state.filtered.length + " fitur";
    if (!state.filtered.length) {
      box.innerHTML = "<div class='empty-state'>Tidak ada poligon yang cocok dengan filter ini.</div>";
      return;
    }

    var sorted = state.filtered.slice().sort(function (a, b) { return b.areaHa - a.areaHa; });
    var html = sorted.map(function (r) {
      var sel = r.idx === state.selectedIdx ? " selected" : "";
      var tagCls = r.gq === "Berubah" ? "change" : "stable";
      var label = r.gq === "Berubah" ? (r.gname + " → " + r.qname) : r.qname;
      return (
        "<button class='feat-item" + sel + "' data-idx='" + r.idx + "'>" +
          "<span class='swatch-sq' style='background:" + r.color + "'></span>" +
          "<div class='feat-item-body'>" +
            "<div class='feat-item-name' title='" + escapeHtml(label) + "'>" + escapeHtml(label) + "</div>" +
            "<div class='feat-item-sub'>" +
              "<span class='tag-mini " + tagCls + "'>" + (r.gq === "Berubah" ? "Berubah" : "Tetap") + "</span>" +
              "<span class='mono'>" + fmtNum(r.areaHa, 2) + " ha</span>" +
            "</div>" +
          "</div>" +
        "</button>"
      );
    }).join("");
    box.innerHTML = html;
  }

  function highlightSelectedInList() {
    var items = $("filtered-list").querySelectorAll(".feat-item");
    for (var i = 0; i < items.length; i++) {
      var idx = parseInt(items[i].getAttribute("data-idx"), 10);
      items[i].classList.toggle("selected", idx === state.selectedIdx);
    }
  }

  function renderDashboard() {
    var list = state.filtered;
    var sumHa = 0, berubahHa = 0, tetapHa = 0, berubahCnt = 0, tetapCnt = 0, polySum = 0;

    list.forEach(function (r) {
      sumHa += r.areaHa;
      polySum += r.polyCount;
      if (r.gq === "Berubah") {
        berubahHa += r.areaHa;
        berubahCnt++;
      } else {
        tetapHa += r.areaHa;
        tetapCnt++;
      }
    });

    var pctOfTotal = state.totalHa > 0 ? (sumHa / state.totalHa) * 100 : 0;
    var pctBerubah = sumHa > 0 ? (berubahHa / sumHa) * 100 : 0;
    var pctTetap = sumHa > 0 ? (tetapHa / sumHa) * 100 : 0;

    $("kpi-total-ha").textContent = fmtNum(sumHa, 2) + " ha";
    $("kpi-total-pct").textContent = fmtNum(pctOfTotal, 1) + "% dari total";

    $("kpi-berubah-ha").textContent = fmtNum(berubahHa, 2) + " ha";
    $("kpi-berubah-sub").textContent = fmtNum(pctBerubah, 1) + "% · " + berubahCnt + " pola";

    $("kpi-tetap-ha").textContent = fmtNum(tetapHa, 2) + " ha";
    $("kpi-tetap-sub").textContent = fmtNum(pctTetap, 1) + "% · " + tetapCnt + " kelas";

    $("kpi-feat-cnt").textContent = list.length + " unit";
    $("kpi-poly-cnt").textContent = fmtNum(polySum, 0) + " poligon";

    // Update SVG Donut (circumference = 2 * PI * 46 = 289.03)
    var C = 289.03;
    var changeOffset = C * (1 - pctBerubah / 100);
    $("donut-change").setAttribute("stroke-dashoffset", changeOffset.toFixed(2));
    $("donut-stable").setAttribute("stroke-dashoffset", sumHa > 0 ? "0" : String(C));
    $("donut-pct").textContent = fmtNum(pctBerubah, 1) + "%";
    $("donut-val-berubah").textContent = fmtNum(berubahHa, 2) + " ha (" + berubahCnt + ")";
    $("donut-val-tetap").textContent = fmtNum(tetapHa, 2) + " ha (" + tetapCnt + ")";

    // Aggregate Top QNAME
    renderBarChart($("chart-top-qname"), aggregateByQname(list).slice(0, 6), sumHa);

    // Top Transitions (Berubah)
    var trans = list.filter(function (r) { return r.gq === "Berubah"; })
      .sort(function (a, b) { return b.areaHa - a.areaHa; })
      .slice(0, 6);
    renderTransitionList($("chart-top-transitions"), trans);
  }

  function aggregateByQname(list) {
    var map = {};
    list.forEach(function (r) {
      if (!map[r.qname]) {
        map[r.qname] = { qname: r.qname, areaHa: 0, color: r.color, count: 0 };
      }
      map[r.qname].areaHa += r.areaHa;
      map[r.qname].count += 1;
    });
    return Object.keys(map).map(function (k) { return map[k]; })
      .sort(function (a, b) { return b.areaHa - a.areaHa; });
  }

  function renderBarChart(el, items, totalHa) {
    if (!items.length) {
      el.innerHTML = "<div class='empty-state'>Tidak ada data.</div>";
      return;
    }
    var maxVal = items[0].areaHa || 1;
    el.innerHTML = items.map(function (it) {
      var w = Math.max(3, (it.areaHa / maxVal) * 100);
      var pct = totalHa > 0 ? (it.areaHa / totalHa) * 100 : 0;
      return (
        "<button class='bar-row' data-qname='" + escapeHtml(it.qname) + "' title='Klik untuk filter kelas ini'>" +
          "<div class='bar-top'>" +
            "<span class='bar-label'>" +
              "<span class='swatch-sq' style='background:" + it.color + ";margin-top:0'></span>" +
              "<span>" + escapeHtml(it.qname) + "</span>" +
            "</span>" +
            "<span class='bar-val mono'>" + fmtNum(it.areaHa, 2) + " ha (" + fmtNum(pct, 1) + "%)</span>" +
          "</div>" +
          "<div class='bar-track'><div class='bar-fill' style='width:" + w.toFixed(1) + "%;background:" + it.color + "'></div></div>" +
        "</button>"
      );
    }).join("");
  }

  function renderTransitionList(el, items) {
    if (!items.length) {
      el.innerHTML = "<div class='empty-state'>Tidak ada fitur berstatus Berubah pada filter ini.</div>";
      return;
    }
    el.innerHTML = items.map(function (r) {
      return (
        "<button class='trans-row' data-idx='" + r.idx + "' title='Klik untuk lihat poligon di 3D'>" +
          "<div class='trans-flow'>" +
            escapeHtml(r.gname) + "<span class='trans-arrow'>&rarr;</span>" + escapeHtml(r.qname) +
          "</div>" +
          "<div class='trans-meta mono'>" +
            "<span>" + r.polyCount + " poligon</span>" +
            "<span><strong>" + fmtNum(r.areaHa, 2) + " ha</strong></span>" +
          "</div>" +
        "</button>"
      );
    }).join("");
  }

  function renderLegend() {
    var q = ($("legend-search").value || "").trim().toLowerCase();
    var agg = aggregateByQname(state.features);
    if (q) {
      agg = agg.filter(function (it) { return it.qname.toLowerCase().indexOf(q) !== -1; });
    }
    $("legend-count").textContent = agg.length;
    var el = $("legend-list");
    if (!agg.length) {
      el.innerHTML = "<div class='empty-state'>Kelas tidak ditemukan.</div>";
      return;
    }
    el.innerHTML = agg.map(function (it) {
      var active = state.qname === it.qname ? " active" : "";
      return (
        "<button class='legend-item" + active + "' data-qname='" + escapeHtml(it.qname) + "'>" +
          "<span class='swatch-sq' style='background:" + it.color + ";margin-top:0'></span>" +
          "<span class='legend-name' title='" + escapeHtml(it.qname) + "'>" + escapeHtml(it.qname) + "</span>" +
          "<span class='legend-area mono'>" + fmtNum(it.areaHa, 1) + " ha</span>" +
        "</button>"
      );
    }).join("");
  }

  function renderModalContent() {
    var list = state.filtered;
    var sumHa = list.reduce(function (a, r) { return a + r.areaHa; }, 0);
    $("modal-scope-text").textContent =
      "Menampilkan " + list.length + " fitur (" + fmtNum(sumHa, 2) + " ha) · Sinkron dengan filter aktif";

    renderBarChart($("modal-chart-qname"), aggregateByQname(list).slice(0, 10), sumHa);
    var trans = list.filter(function (r) { return r.gq === "Berubah"; })
      .sort(function (a, b) { return b.areaHa - a.areaHa; })
      .slice(0, 10);
    renderTransitionList($("modal-chart-trans"), trans);
    renderModalTable();
  }

  function renderModalTable() {
    var q = ($("table-search").value || "").trim().toLowerCase();
    var sortBy = $("table-sort").value;
    var rows = state.filtered.slice();
    if (q) {
      rows = rows.filter(function (r) { return r.searchBlob.indexOf(q) !== -1; });
    }
    rows.sort(function (a, b) {
      if (sortBy === "area_asc") return a.areaHa - b.areaHa;
      if (sortBy === "qname_asc") return a.qname.localeCompare(b.qname);
      if (sortBy === "gq_change") {
        if (a.gq !== b.gq) return a.gq === "Berubah" ? -1 : 1;
        return b.areaHa - a.areaHa;
      }
      return b.areaHa - a.areaHa;
    });

    $("table-row-count").textContent = rows.length;
    var tbody = $("attr-tbody");
    if (!rows.length) {
      tbody.innerHTML = "<tr><td colspan='7' class='empty-state'>Tidak ada baris yang cocok.</td></tr>";
      return;
    }

    tbody.innerHTML = rows.map(function (r) {
      var cls = r.gq === "Berubah" ? "change" : "stable";
      return (
        "<tr>" +
          "<td><span class='swatch-sq' style='display:inline-block;margin-right:6px;background:" + r.color + "'></span>" + escapeHtml(r.qname) + "</td>" +
          "<td>" + escapeHtml(r.gname) + "</td>" +
          "<td><span class='tag-mini " + cls + "'>" + r.gq + "</span></td>" +
          "<td class='num mono'>" + fmtNum(r.areaHa, 2) + "</td>" +
          "<td class='num mono'>" + fmtNum(r.areaM2, 0) + "</td>" +
          "<td class='num mono'>" + r.polyCount + "</td>" +
          "<td><button class='btn-outline-sm modal-fly-btn' data-idx='" + r.idx + "'>Lihat di 3D</button></td>" +
        "</tr>"
      );
    }).join("");
  }

  function exportFilteredCSV() {
    var headers = ["OBJECTID", "QNAME", "GNAME", "GQ", "GQNAME", "LUAS_HA", "LUAS_M2", "PTNIDRI", "PTNIDRI_1", "WADMKD", "WADMKC", "WADMKK", "PDATE", "JUMLAH_POLIGON"];
    var lines = [headers.join(",")];
    state.filtered.forEach(function (r) {
      var row = [
        r.objectId, r.qname, r.gname, r.gq, r.gqname,
        r.areaHa.toFixed(4), r.areaM2.toFixed(2),
        r.ptnidri, r.ptnidri1, r.wadmkd, r.wadmkc, r.wadmkk, r.pdate, r.polyCount
      ].map(function (v) {
        return '"' + String(v === undefined || v === null ? "" : v).replace(/"/g, '""') + '"';
      });
      lines.push(row.join(","));
    });
    var blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = "argodadi_ptn_3d_filtered.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // Camera Presets
  function setCameraPreset(preset) {
    var box = state.polyLayer ? state.polyLayer.boundingBox() : app.scene.boundingBox();
    if (!box || box.isEmpty()) return;
    var c = box.getCenter(new THREE.Vector3());
    var size = box.getSize(new THREE.Vector3());
    var span = Math.max(size.x, size.y, 1200);

    if (preset === "iso") {
      app.camera.position.set(c.x + span * 0.55, c.y - span * 0.72, c.z + span * 0.58);
    } else if (preset === "top") {
      app.camera.position.set(c.x, c.y - 10, c.z + span * 1.15);
    } else if (preset === "low") {
      app.camera.position.set(c.x - span * 0.45, c.y - span * 0.78, c.z + span * 0.24);
    } else if (preset === "reset") {
      app.camera.position.set(c.x, c.y - span * 0.85, c.z + span * 0.65);
    }
    app.controls.target.copy(c);
    app.camera.lookAt(c);
    app.updateControlsAndRender();
  }

  function populateDropdowns() {
    var gSet = {}, qSet = {};
    state.features.forEach(function (r) {
      gSet[r.gname] = (gSet[r.gname] || 0) + 1;
      qSet[r.qname] = (qSet[r.qname] || 0) + 1;
    });

    var gNames = Object.keys(gSet).sort();
    var qNames = Object.keys(qSet).sort();

    var gSel = $("filter-gname");
    gSel.innerHTML = "<option value=''>Semua penggunaan awal (" + gNames.length + ")</option>" +
      gNames.map(function (n) { return "<option value='" + escapeHtml(n) + "'>" + escapeHtml(n) + " (" + gSet[n] + ")</option>"; }).join("");

    var qSel = $("filter-qname");
    qSel.innerHTML = "<option value=''>Semua penggunaan terkini (" + qNames.length + ")</option>" +
      qNames.map(function (n) { return "<option value='" + escapeHtml(n) + "'>" + escapeHtml(n) + " (" + qSet[n] + ")</option>"; }).join("");
  }

  function resetAllFilters() {
    state.gq = "ALL";
    state.search = "";
    state.gname = "";
    state.qname = "";
    state.minHa = null;
    state.maxHa = null;

    $("filter-search").value = "";
    $("clear-search").classList.add("hidden");
    $("filter-gname").value = "";
    $("filter-qname").value = "";
    $("filter-min-ha").value = "";
    $("filter-max-ha").value = "";

    var pills = $("filter-gq").querySelectorAll(".pill-btn");
    for (var i = 0; i < pills.length; i++) {
      pills[i].classList.toggle("active", pills[i].getAttribute("data-gq") === "ALL");
    }
    applyFilters();
  }

  function bindEvents() {
    // Panel collapse toggles
    $("toggle-left").addEventListener("click", function () {
      var collapsed = document.body.classList.toggle("left-collapsed");
      this.classList.toggle("active", !collapsed);
    });
    $("toggle-right").addEventListener("click", function () {
      var collapsed = document.body.classList.toggle("right-collapsed");
      this.classList.toggle("active", !collapsed);
    });

    // Left panel tabs
    document.querySelectorAll(".panel-tab").forEach(function (btn) {
      btn.addEventListener("click", function () {
        document.querySelectorAll(".panel-tab").forEach(function (b) { b.classList.remove("active"); });
        document.querySelectorAll(".tab-pane").forEach(function (p) { p.classList.remove("active"); });
        btn.classList.add("active");
        $(btn.getAttribute("data-tab")).classList.add("active");
      });
    });

    // Theme toggle
    $("theme-toggle").addEventListener("click", function () {
      state.theme = state.theme === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", state.theme);
      $("icon-moon").classList.toggle("hidden", state.theme === "dark");
      $("icon-sun").classList.toggle("hidden", state.theme === "light");
      if (state.dimMaterial) {
        state.dimMaterial.color.setHex(state.theme === "dark" ? 0x475569 : 0x94a3b8);
      }
      setCanvasBackground(state.theme);
    });

    // Extrusion mode switch
    $("extrusion-mode").addEventListener("click", function (e) {
      var btn = e.target.closest(".seg-btn");
      if (!btn) return;
      $("extrusion-mode").querySelectorAll(".seg-btn").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      state.extrusionMode = btn.getAttribute("data-mode");
      applyExtrusion();
    });

    // GQ Status pills
    $("filter-gq").addEventListener("click", function (e) {
      var btn = e.target.closest(".pill-btn");
      if (!btn) return;
      $("filter-gq").querySelectorAll(".pill-btn").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      state.gq = btn.getAttribute("data-gq");
      applyFilters();
    });

    // Donut quick filter buttons
    $("donut-btn-berubah").addEventListener("click", function () {
      state.gq = state.gq === "Berubah" ? "ALL" : "Berubah";
      syncGqPills();
      applyFilters();
    });
    $("donut-btn-tetap").addEventListener("click", function () {
      state.gq = state.gq === "Tidak Berubah" ? "ALL" : "Tidak Berubah";
      syncGqPills();
      applyFilters();
    });

    function syncGqPills() {
      $("filter-gq").querySelectorAll(".pill-btn").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-gq") === state.gq);
      });
    }

    // Search input
    $("filter-search").addEventListener("input", function () {
      state.search = this.value;
      $("clear-search").classList.toggle("hidden", !this.value);
      applyFilters();
    });
    $("clear-search").addEventListener("click", function () {
      $("filter-search").value = "";
      state.search = "";
      this.classList.add("hidden");
      applyFilters();
    });

    // Dropdowns
    $("filter-gname").addEventListener("change", function () {
      state.gname = this.value;
      applyFilters();
    });
    $("filter-qname").addEventListener("change", function () {
      state.qname = this.value;
      applyFilters();
    });

    // Area range
    $("filter-min-ha").addEventListener("input", function () {
      state.minHa = this.value === "" ? null : parseFloat(this.value);
      applyFilters();
    });
    $("filter-max-ha").addEventListener("input", function () {
      state.maxHa = this.value === "" ? null : parseFloat(this.value);
      applyFilters();
    });

    // Unmatched display mode
    $("unmatched-mode").addEventListener("click", function (e) {
      var btn = e.target.closest(".pill-btn");
      if (!btn) return;
      $("unmatched-mode").querySelectorAll(".pill-btn").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      state.unmatchedMode = btn.getAttribute("data-umode");
      applyFilters();
    });

    // Zoom to filtered polygons
    $("btn-zoom-filtered").addEventListener("click", function () {
      if (!state.filtered.length) return;
      var box = new THREE.Box3();
      state.filtered.forEach(function (r) {
        if (r.obj) box.expandByObject(r.obj);
      });
      zoomToBox(box);
    });

    // Reset filters
    $("btn-reset-filter").addEventListener("click", resetAllFilters);

    // Click item in filtered list
    $("filtered-list").addEventListener("click", function (e) {
      var btn = e.target.closest(".feat-item");
      if (!btn) return;
      selectAndFocusFeature(parseInt(btn.getAttribute("data-idx"), 10), true);
    });

    // Legend search & click
    $("legend-search").addEventListener("input", renderLegend);
    $("legend-list").addEventListener("click", function (e) {
      var btn = e.target.closest(".legend-item");
      if (!btn) return;
      var qn = btn.getAttribute("data-qname");
      state.qname = state.qname === qn ? "" : qn;
      $("filter-qname").value = state.qname;
      applyFilters();
    });

    // Dashboard bar chart click -> filter by QNAME
    function handleBarClick(e) {
      var btn = e.target.closest(".bar-row");
      if (!btn) return;
      var qn = btn.getAttribute("data-qname");
      state.qname = state.qname === qn ? "" : qn;
      $("filter-qname").value = state.qname;
      applyFilters();
    }
    $("chart-top-qname").addEventListener("click", handleBarClick);
    $("modal-chart-qname").addEventListener("click", function (e) {
      handleBarClick(e);
      if (state.qname) $("analytics-modal").classList.add("hidden");
    });

    // Dashboard transition click -> fly to feature
    function handleTransClick(e) {
      var btn = e.target.closest(".trans-row");
      if (!btn) return;
      $("analytics-modal").classList.add("hidden");
      selectAndFocusFeature(parseInt(btn.getAttribute("data-idx"), 10), true);
    }
    $("chart-top-transitions").addEventListener("click", handleTransClick);
    $("modal-chart-trans").addEventListener("click", handleTransClick);

    // Layer controls
    $("layer-poly-vis").addEventListener("change", function () {
      if (state.polyLayer) state.polyLayer.visible = this.checked;
    });
    $("layer-poly-op").addEventListener("input", function () {
      var v = parseInt(this.value, 10) / 100;
      state.polyOpacity = v;
      $("layer-poly-op-val").textContent = this.value + "%";
      if (state.polyLayer) state.polyLayer.opacity = v;
    });
    $("layer-dem-vis").addEventListener("change", function () {
      if (state.demLayer) state.demLayer.visible = this.checked;
    });
    $("layer-dem-op").addEventListener("input", function () {
      var v = parseInt(this.value, 10) / 100;
      state.demOpacity = v;
      $("layer-dem-op-val").textContent = this.value + "%";
      if (state.demLayer) state.demLayer.opacity = v;
    });
    $("toggle-wireframe").addEventListener("change", function () {
      app.setWireframeMode(this.checked);
    });

    // Inspector actions
    $("insp-close").addEventListener("click", function () {
      $("inspector-card").classList.add("hidden");
      state.selectedIdx = null;
      app.highlightFeature(null);
      app.render();
      highlightSelectedInList();
    });
    $("insp-zoom").addEventListener("click", function () {
      if (state.selectedIdx !== null) {
        zoomToBox(getFeatureBox(state.features[state.selectedIdx]));
      }
    });
    $("insp-orbit").addEventListener("click", function () {
      if (state.lastClickPoint) {
        app.cameraAction.orbit(state.lastClickPoint.x, state.lastClickPoint.y, state.lastClickPoint.z);
      } else if (state.selectedIdx !== null) {
        var box = getFeatureBox(state.features[state.selectedIdx]);
        if (box && !box.isEmpty()) {
          var c = box.getCenter(new THREE.Vector3());
          app.cameraAction.orbit(c.x, c.y, c.z);
        }
      }
    });
    $("insp-measure").addEventListener("click", function () {
      if (app.measure) {
        app.measure.start();
        $("measure-banner").classList.remove("hidden");
        $("dock-measure").classList.add("active");
      }
    });

    // Camera Dock
    document.querySelectorAll(".dock-btn[data-cam]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        setCameraPreset(btn.getAttribute("data-cam"));
      });
    });

    $("dock-orbit").addEventListener("click", function () {
      var active = !app.controls.autoRotate;
      app.setRotateAnimationMode(active);
      this.classList.toggle("active", active);
    });

    $("dock-measure").addEventListener("click", function () {
      if (!app.measure) return;
      if (app.measure.isActive) {
        app.measure.clear();
        $("measure-banner").classList.add("hidden");
        this.classList.remove("active");
      } else {
        app.measure.start();
        $("measure-banner").classList.remove("hidden");
        this.classList.add("active");
      }
    });

    $("measure-stop").addEventListener("click", function () {
      if (app.measure) app.measure.clear();
      $("measure-banner").classList.add("hidden");
      $("dock-measure").classList.remove("active");
    });

    $("dock-shot").addEventListener("click", function () {
      app.render();
      var canvas = app.renderer.domElement;
      var a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = "webgis_3d_argodadi.png";
      a.click();
    });

    // Full Analytics Modal
    $("open-analytics").addEventListener("click", function () {
      $("analytics-modal").classList.remove("hidden");
      renderModalContent();
    });
    $("modal-close").addEventListener("click", function () {
      $("analytics-modal").classList.add("hidden");
    });
    $("analytics-modal").addEventListener("click", function (e) {
      if (e.target === this) this.classList.add("hidden");
    });
    $("table-search").addEventListener("input", renderModalTable);
    $("table-sort").addEventListener("change", renderModalTable);
    $("attr-tbody").addEventListener("click", function (e) {
      var btn = e.target.closest(".modal-fly-btn");
      if (!btn) return;
      $("analytics-modal").classList.add("hidden");
      selectAndFocusFeature(parseInt(btn.getAttribute("data-idx"), 10), true);
    });

    $("btn-export-csv-quick").addEventListener("click", exportFilteredCSV);
    $("modal-export-csv").addEventListener("click", exportFilteredCSV);

    // Escape key closes modal or inspector
    window.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        if (!$("analytics-modal").classList.contains("hidden")) {
          $("analytics-modal").classList.add("hidden");
        } else if (!$("inspector-card").classList.contains("hidden")) {
          $("insp-close").click();
        }
      }
    });
  }

  // Load scene and bootstrap everything
  app.loadSceneFile("./data/index/scene.js", function () {
    app.start();
  }, function () {
    var polyLayer = app.scene.mapLayers[0];
    var demLayer = app.scene.mapLayers[1];
    state.polyLayer = polyLayer;
    state.demLayer = demLayer;

    // Create shared dim material for "Dim Others" context mode
    state.dimMaterial = new THREE.MeshLambertMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.14,
      depthWrite: false
    });

    // Set cleaner default polygon opacity (0.75)
    if (polyLayer) {
      polyLayer.opacity = state.polyOpacity;
      var rawFeats = polyLayer.features || [];
      var mats = (polyLayer.materials && polyLayer.materials.array) ? polyLayer.materials.array : [];

      var totalHa = 0;
      var cntBerubah = 0;
      var cntTetap = 0;

      state.features = rawFeats.map(function (f, idx) {
        var p = f.prop || [];
        var areaM2 = parseAreaM2(p[4]);
        var areaHa = areaM2 / 10000;
        totalHa += areaHa;

        var gq = p[11] || "Tidak Berubah";
        if (gq === "Berubah") cntBerubah++; else cntTetap++;

        var mtlIdx = (f.mtl && f.mtl.idx !== undefined) ? f.mtl.idx : 0;
        var matEntry = mats[mtlIdx];
        var hexColor = "#64748b";
        if (matEntry && matEntry.mtl && matEntry.mtl.color) {
          hexColor = "#" + matEntry.mtl.color.getHexString();
        } else if (matEntry && matEntry.origProp && matEntry.origProp.c !== undefined) {
          hexColor = colorIntToHex(matEntry.origProp.c);
        }

        var obj = (f.objs && f.objs[0]) ? f.objs[0] : null;
        var meshes = [];
        if (obj) {
          obj.traverse(function (child) {
            if (child.isMesh) {
              child.userData._origMtl = child.material;
              meshes.push(child);
            }
          });
        }

        var polyCount = (f.geom && f.geom.polygons) ? f.geom.polygons.length : meshes.length;

        return {
          idx: idx,
          obj: obj,
          meshes: meshes,
          polyCount: polyCount,
          color: hexColor,
          qname: p[0] || "—",
          gname: p[1] || "—",
          ptnidri: p[2] || "",
          ptnidri1: p[3] || "",
          areaM2: areaM2,
          areaHa: areaHa,
          objectId: p[5] !== undefined ? p[5] : idx,
          wadmkk: p[6] || "Bantul",
          wadmkc: p[7] || "Sedayu",
          wadmkd: p[8] || "Argodadi",
          pdate: p[9] || "2026-01-07",
          gq: gq,
          gqname: p[12] || (p[0] || ""),
          matched: true,
          searchBlob: [p[0], p[1], p[2], p[3], p[11], p[12]].join(" ").toLowerCase()
        };
      });

      state.totalHa = totalHa;
      $("cnt-all").textContent = state.features.length;
      $("cnt-berubah").textContent = cntBerubah;
      $("cnt-tetap").textContent = cntTetap;
    }

    populateDropdowns();
    bindEvents();
    applyExtrusion();
    applyFilters();
    setCameraPreset("iso");
  });
})();
