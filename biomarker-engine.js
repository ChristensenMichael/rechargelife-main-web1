/**
 * RechargeLife Lab — Deterministisk Biomarker Regnemotor (Lag 1)
 * Håndterer normalisering, enhedskonvertering, zone-scoring, automatiske ratios,
 * dynamisk kategori-scoring med dækningsgrad og tidslinje-delta.
 */
(function (global) {
  'use strict';

  function normalizeText(str) {
    return String(str || '')
      .toLowerCase()
      .normalize('NFKC')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeUnit(unit) {
    return normalizeText(unit).replace(/\s/g, '');
  }

  function round(val, decimals = 2) {
    if (val === null || val === undefined || Number.isNaN(val)) return null;
    const factor = Math.pow(10, decimals);
    return Math.round(val * factor) / factor;
  }

  function formatDa(val, decimals = 2) {
    if (val === null || val === undefined || Number.isNaN(val)) return '–';
    return Number(val).toLocaleString('da-DK', {
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals
    });
  }

  /**
   * Finder canonical_id enten direkte eller via alias-opslag på raw_name.
   */
  function resolveMarkerConfig(rawMarker, catalog) {
    const markers = catalog.markers || {};
    const cid = normalizeText(rawMarker.canonical_id);
    if (cid && cid !== 'unknown' && markers[cid]) {
      return markers[cid];
    }

    const rawName = normalizeText(rawMarker.raw_name);
    if (!rawName) return null;

    for (const cfg of Object.values(markers)) {
      if (normalizeText(cfg.name_da) === rawName) return cfg;
      if (Array.isArray(cfg.aliases)) {
        for (const alias of cfg.aliases) {
          if (normalizeText(alias) === rawName) return cfg;
        }
      }
    }
    return null;
  }

  /**
   * Deterministisk enhedskonvertering til markørens primary_unit.
   */
  function convertToPrimaryUnit(value, unit, cfg) {
    const num = Number(value);
    if (Number.isNaN(num)) {
      return { value: null, unit: cfg.primary_unit, converted: false };
    }

    const normInput = normalizeUnit(unit);
    const normPrimary = normalizeUnit(cfg.primary_unit);

    if (!normInput || normInput === normPrimary) {
      return { value: round(num, 3), unit: cfg.primary_unit, converted: false };
    }

    const convMap = cfg.conversions || {};
    const rule = convMap[normInput];
    if (!rule) {
      return { value: round(num, 3), unit: unit || cfg.primary_unit, converted: false, unitWarning: true };
    }

    let convertedVal = num;
    if (rule.type === 'multiply') {
      convertedVal = num * rule.factor;
    } else if (rule.type === 'linear') {
      convertedVal = num * rule.factor + (rule.offset || 0);
    }

    return {
      value: round(convertedVal, 2),
      unit: cfg.primary_unit,
      converted: true,
      originalValue: num,
      originalUnit: unit
    };
  }

  /**
   * Evaluerer en værdi mod optimal_ref og clinical_ref og returnerer zone + score (0–100).
   */
  function evaluateValue(val, refConfig) {
    const opt = refConfig.optimal_ref;
    const clin = refConfig.clinical_ref;
    const polarity = refConfig.polarity || 'range';

    if (val === null || val === undefined || Number.isNaN(val)) {
      return { zone: 'unknown', label_da: 'Ukendt', score: null, direction: 'none' };
    }

    const inOptimal = val >= opt.min && val <= opt.max;
    if (inOptimal) {
      return { zone: 'optimal', label_da: 'Optimal', score: 100, direction: 'in_range' };
    }

    // Hvis "lower_better" og værdien er under opt.min, er den stadig optimal (medmindre under clin.min)
    if (polarity === 'lower_better' && val < opt.min && val >= clin.min) {
      return { zone: 'optimal', label_da: 'Optimal', score: 100, direction: 'in_range' };
    }
    if (polarity === 'higher_better' && val > opt.max && val <= clin.max) {
      return { zone: 'optimal', label_da: 'Optimal', score: 100, direction: 'in_range' };
    }

    const inClinical = val >= clin.min && val <= clin.max;
    if (inClinical) {
      // Beregn hvor tæt den er på optimal-spændet (score 65–92)
      let distRatio = 0.5;
      if (val < opt.min && opt.min > clin.min) {
        distRatio = (opt.min - val) / (opt.min - clin.min);
      } else if (val > opt.max && clin.max > opt.max) {
        distRatio = (val - opt.max) / (clin.max - opt.max);
      }
      const clamped = Math.max(0, Math.min(1, distRatio));
      const score = Math.round(92 - clamped * 27);
      const direction = val < opt.min ? 'low' : 'high';
      return {
        zone: 'normal',
        label_da: direction === 'low' ? 'Normal (lav side)' : 'Normal (høj side)',
        score,
        direction
      };
    }

    // Udenfor klinisk referenceinterval (score 15–55 afhængigt af afvigelse)
    const span = Math.max(clin.max - clin.min, 1);
    const overshoot = val < clin.min ? (clin.min - val) / span : (val - clin.max) / span;
    const score = Math.max(15, Math.round(55 - Math.min(1, overshoot) * 40));
    const direction = val < clin.min ? 'low' : 'high';

    return {
      zone: 'out_of_range',
      label_da: direction === 'low' ? 'Under reference' : 'Over reference',
      score,
      direction
    };
  }

  /**
   * Beregner automatiske afledte markører (ratios) når de nødvendige input findes.
   */
  function computeDerivedRatios(normalizedMap, catalog) {
    const results = [];
    const defs = catalog.derived_ratios || [];

    const getVal = (id) => (normalizedMap[id] && normalizedMap[id].value !== null ? normalizedMap[id].value : null);

    for (const def of defs) {
      const hasAll = def.requires.every((reqId) => getVal(reqId) !== null);
      if (!hasAll) continue;

      let value = null;
      if (def.id === 'tg_hdl_ratio') {
        const hdl = getVal('hdl_c');
        if (hdl > 0) value = round(getVal('triglycerides') / hdl, 2);
      } else if (def.id === 'homa_ir') {
        // HOMA-IR med glukose i mmol/L og insulin i pmol/L:
        // insulin (µIU/mL) = pmol/L / 6.945 -> HOMA-IR = (glucose * insulin_uIU) / 22.5
        const glu = getVal('fasting_glucose');
        const insUiu = getVal('fasting_insulin') / 6.945;
        value = round((glu * insUiu) / 22.5, 2);
      } else if (def.id === 'non_hdl_c') {
        value = round(getVal('total_cholesterol') - getVal('hdl_c'), 2);
      } else if (def.id === 'remnant_cholesterol') {
        value = round(Math.max(0, getVal('total_cholesterol') - getVal('hdl_c') - getVal('ldl_c')), 2);
      } else if (def.id === 'total_hdl_ratio') {
        const hdl = getVal('hdl_c');
        if (hdl > 0) value = round(getVal('total_cholesterol') / hdl, 2);
      } else if (def.id === 'free_androgen_index') {
        const shbg = getVal('shbg');
        if (shbg > 0) value = round((getVal('testosterone_total') / shbg) * 100, 1);
      }

      if (value === null) continue;

      const evalRes = evaluateValue(value, def);
      results.push({
        id: def.id,
        name_da: def.name_da,
        value,
        display_value: formatDa(value, 2),
        unit: def.unit,
        categories: def.categories,
        derived: true,
        requires: def.requires,
        clinical_ref: def.clinical_ref,
        optimal_ref: def.optimal_ref,
        weight: def.weight || 1.0,
        short_note_da: def.short_note_da,
        ...evalRes
      });
    }

    return results;
  }

  /**
   * Hovedfunktion: Analyserer ét sæt udtrukne blodprøvedata.
   */
  function analyzePanel(extractedPayload, catalog) {
    const rawMarkers = Array.isArray(extractedPayload?.markers) ? extractedPayload.markers : [];
    const normalizedMarkers = [];
    const unknownMarkers = [];
    const normalizedMap = {};

    for (const raw of rawMarkers) {
      const cfg = resolveMarkerConfig(raw, catalog);
      if (!cfg) {
        unknownMarkers.push({
          raw_name: raw.raw_name || 'Ukendt markør',
          value: raw.value,
          display_value: formatDa(raw.value, 2),
          unit: raw.unit || '',
          ref_min: raw.ref_min ?? null,
          ref_max: raw.ref_max ?? null,
          confidence: raw.confidence || 'medium'
        });
        continue;
      }

      const conv = convertToPrimaryUnit(raw.value, raw.unit, cfg);
      const evalRes = evaluateValue(conv.value, cfg);

      const item = {
        id: cfg.id,
        name_da: cfg.name_da,
        raw_name: raw.raw_name || cfg.name_da,
        value: conv.value,
        display_value: formatDa(conv.value, 2),
        unit: conv.unit,
        converted: conv.converted,
        unitWarning: Boolean(conv.unitWarning),
        categories: cfg.categories,
        clinical_ref: cfg.clinical_ref,
        optimal_ref: cfg.optimal_ref,
        lab_ref: {
          min: raw.ref_min ?? null,
          max: raw.ref_max ?? null
        },
        weight: cfg.weight || 1.0,
        confidence: raw.confidence || 'high',
        short_note_da: cfg.short_note_da,
        derived: false,
        ...evalRes
      };

      normalizedMarkers.push(item);
      normalizedMap[cfg.id] = item;
    }

    // 1. Beregn automatiske ratios
    const derivedRatios = computeDerivedRatios(normalizedMap, catalog);

    // 2. Dynamisk kategori-scoring med dækningsgrad
    const categoryScores = {};
    const allItemsForScoring = [...normalizedMarkers, ...derivedRatios];

    for (const [catId, catMeta] of Object.entries(catalog.categories || {})) {
      // Find hvor mange mulige basismarkører kataloget har i denne kategori
      const possibleBaseIds = Object.values(catalog.markers || {})
        .filter((m) => (m.categories || []).includes(catId))
        .map((m) => m.id);

      const presentItems = allItemsForScoring.filter(
        (m) => (m.categories || []).includes(catId) && typeof m.score === 'number'
      );

      const presentBaseCount = normalizedMarkers.filter((m) => (m.categories || []).includes(catId)).length;
      const totalBaseCount = possibleBaseIds.length;
      const coveragePct = totalBaseCount > 0 ? Math.round((presentBaseCount / totalBaseCount) * 100) : 0;

      let weightedSum = 0;
      let totalWeight = 0;
      for (const item of presentItems) {
        const w = item.weight || 1.0;
        weightedSum += item.score * w;
        totalWeight += w;
      }

      const score = totalWeight > 0 ? Math.round(weightedSum / totalWeight) : null;

      categoryScores[catId] = {
        id: catId,
        name_da: catMeta.name_da,
        color: catMeta.color,
        score,
        available_base_count: presentBaseCount,
        total_base_count: totalBaseCount,
        coverage_pct: coveragePct,
        coverage_label_da: `Baseret på ${presentBaseCount} af ${totalBaseCount} markører`,
        has_data: presentItems.length > 0
      };
    }

    // 3. Samlet overordnet score (kun kategorier med data)
    const activeCats = Object.values(categoryScores).filter((c) => c.has_data && c.score !== null);
    const overallScore = activeCats.length > 0
      ? Math.round(activeCats.reduce((acc, c) => acc + c.score, 0) / activeCats.length)
      : null;

    // 4. Data klar til spider-chart / radar-graf (udelader evt. tomme kategorier eller viser 0 med markering)
    const radarSeries = Object.values(categoryScores).map((c) => ({
      id: c.id,
      label: c.name_da,
      score: c.score,
      coverage: c.coverage_label_da,
      has_data: c.has_data
    }));

    return {
      test_date: extractedPayload?.test_date || null,
      lab_source: extractedPayload?.lab_source || 'Ukendt laboratorium',
      overall_score: overallScore,
      category_scores: categoryScores,
      radar_series: radarSeries,
      markers: normalizedMarkers,
      derived_ratios: derivedRatios,
      unknown_markers: unknownMarkers,
      stats: {
        recognized_count: normalizedMarkers.length,
        derived_count: derivedRatios.length,
        unknown_count: unknownMarkers.length,
        optimal_count: allItemsForScoring.filter((m) => m.zone === 'optimal').length,
        out_of_range_count: allItemsForScoring.filter((m) => m.zone === 'out_of_range').length
      }
    };
  }

  /**
   * Sammenligner to analyserede paneler (før/efter) og beregner delta og retning.
   */
  function comparePanels(olderAnalysis, newerAnalysis) {
    const oldMap = {};
    for (const m of [...(olderAnalysis.markers || []), ...(olderAnalysis.derived_ratios || [])]) {
      oldMap[m.id] = m;
    }

    const deltas = [];
    for (const m of [...(newerAnalysis.markers || []), ...(newerAnalysis.derived_ratios || [])]) {
      const prev = oldMap[m.id];
      if (!prev || prev.value === null || m.value === null) continue;

      const diff = round(m.value - prev.value, 2);
      const pct = prev.value !== 0 ? round((diff / prev.value) * 100, 1) : null;
      const scoreDiff = (m.score ?? 0) - (prev.score ?? 0);

      let trend = 'stable';
      if (scoreDiff >= 5) trend = 'improved';
      else if (scoreDiff <= -5) trend = 'worsened';

      deltas.push({
        id: m.id,
        name_da: m.name_da,
        unit: m.unit,
        previous_value: prev.value,
        current_value: m.value,
        diff,
        diff_pct: pct,
        previous_score: prev.score,
        current_score: m.score,
        trend
      });
    }

    return {
      from_date: olderAnalysis.test_date,
      to_date: newerAnalysis.test_date,
      overall_score_diff:
        newerAnalysis.overall_score !== null && olderAnalysis.overall_score !== null
          ? newerAnalysis.overall_score - olderAnalysis.overall_score
          : null,
      deltas
    };
  }

  /**
   * Bygger et kompakt, anonymiseret payload til Lag 2 (AI-syntese).
   */
  function buildSynthesisPayload(analysis, comparison = null) {
    return {
      test_date: analysis.test_date,
      overall_score: analysis.overall_score,
      categories: Object.values(analysis.category_scores)
        .filter((c) => c.has_data)
        .map((c) => ({
          name: c.name_da,
          score: c.score,
          coverage: c.coverage_label_da
        })),
      markers: analysis.markers.map((m) => ({
        id: m.id,
        name: m.name_da,
        value: m.value,
        unit: m.unit,
        zone: m.zone,
        direction: m.direction,
        optimal_range: `${m.optimal_ref.min}-${m.optimal_ref.max}`
      })),
      derived_ratios: analysis.derived_ratios.map((r) => ({
        id: r.id,
        name: r.name_da,
        value: r.value,
        unit: r.unit,
        zone: r.zone
      })),
      comparison: comparison
        ? {
            from_date: comparison.from_date,
            to_date: comparison.to_date,
            overall_score_diff: comparison.overall_score_diff,
            notable_changes: comparison.deltas.filter((d) => d.trend !== 'stable')
          }
        : null
    };
  }

  const api = {
    analyzePanel,
    comparePanels,
    buildSynthesisPayload,
    evaluateValue,
    formatDa
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.BiomarkerEngine = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
