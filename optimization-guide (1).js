/**
 * RechargeLife Lab — Optimeringsguide & Følsomhedsanalyse (Biologisk alder, blodtal, RHR & HRV)
 * Tager højde for kosttilskud (fx kreatin) og manuelt udeladte markører, så disse springes over
 * og andre, reelt påvirkelige markører vægtes højere i de 3-punkts handlingsguider.
 */
(function (global) {
  'use strict';

  const ACTION_GUIDES = {
    CRP: {
      title: 'hs-CRP (inflammation)',
      want: 'sænkes',
      unit: 'mg/L',
      targetLabel: '< 0,5 mg/L',
      tips: [
        'Prioritér 7–8 timers stabil søvn og skru ned for akut overtræning eller vedvarende stress i 2–4 uger før næste måling.',
        'Skær ned på ultraforarbejdet mad og raffineret sukker, og øg indtaget af fed fisk (omega-3), grøntsager og ekstra jomfru olivenolie.',
        'Tjek for skjulte inflammationskilder (fx tandkød, infektion eller øget taljemål) og drøft vedvarende forhøjet CRP med din læge.'
      ]
    },
    GLU: {
      title: 'Fastende glukose',
      want: 'sænkes',
      unit: 'mmol/L',
      targetLabel: '4,2–5,0 mmol/L',
      tips: [
        'Gå 10–15 minutter efter dagens største måltider og træn styrke 2–3 gange ugentligt for at øge musklernes glukoseoptag.',
        'Spis protein, fibre og sunde fedtstoffer før kulhydrater, og undgå sene aftensnacks de sidste 2–3 timer før sengetid.',
        'Fokusér på stabil søvn – blot få nætter med søvnunderskud kan hæve fastende morgenglukose mærkbart.'
      ]
    },
    ALB: {
      title: 'Albumin (ALB)',
      want: 'øges',
      unit: 'g/L',
      targetLabel: '43–48 g/L',
      tips: [
        'Sikr et stabilt dagligt proteinindtag (typisk 1,4–1,8 g/kg kropsvægt fra fx æg, fisk, fjerkræ og mejeriprodukter/bælgfrugter).',
        'Dæmp lavgradig inflammation, da albumin falder, når kroppen er i en inflammatorisk tilstand.',
        'Understøt leverens sundhed (begræns alkohol) – og drøft lavt albumin med din læge, hvis det ligger under referenceintervallet.'
      ]
    },
    'RDW-CV': {
      title: 'RDW-CV (røde blodlegemers variation)',
      want: 'sænkes',
      unit: '%',
      targetLabel: '11,7–12,8 %',
      tips: [
        'Tjek status på B12, folat og ferritin/jern – mangel på disse er en af de hyppigste årsager til stigende RDW.',
        'Byg regelmæssig Zone 2-konditionstræning og næringstæt, antiinflammatorisk kost ind i ugen.',
        'Ligger RDW-CV over klinisk reference, bør det altid vurderes sammen med hæmoglobin og MCV hos egen læge.'
      ]
    },
    MCV: {
      title: 'MCV (røde blodlegemers størrelse)',
      want: 'sænkes',
      unit: 'fL',
      targetLabel: '82–92 fL',
      tips: [
        'Få målt B12 og folat – selv let mangel kan få MCV til at kravle opad.',
        'Hold pause med eller reducér alkohol i 4–6 uger, da alkohol er en hyppig årsag til let forhøjet MCV.',
        'Drøft vedvarende forhøjet MCV med din læge for at udelukke stofskifte- eller knoglemarvsårsager.'
      ]
    },
    ALP: {
      title: 'Basisk fosfatase (ALP)',
      want: 'sænkes',
      unit: 'U/L',
      targetLabel: '45–80 U/L',
      tips: [
        'Sikr et godt D-vitaminniveau og tilstrækkeligt kalcium/magnesium, da lavt D-vitamin kan presse ALP op.',
        'Aflast leveren ved at begrænse alkohol, fruktose og ultraforarbejdede fødevarer.',
        'Ved værdier over referenceintervallet bør ALP følges op med GGT og lægefaglig vurdering.'
      ]
    },
    WBC: {
      title: 'Hvide blodlegemer (WBC)',
      want: 'sænkes',
      unit: '10^9/L',
      targetLabel: '3,8–5,8 10^9/L',
      tips: [
        'Undgå rygning og prioritér restitution, da kronisk stress og dårlig søvn kan holde WBC forhøjet.',
        'Skru op for regelmæssig moderat konditionstræning (Zone 2) og antiinflammatorisk kost.',
        'Gentag prøven, når du er helt fri for infektion, og tal med lægen ved vedvarende afvigelse.'
      ]
    },
    'LYMP%': {
      title: 'Lymfocytter (%)',
      want: 'øges',
      unit: '%',
      targetLabel: '28–40 %',
      tips: [
        'Prioritér restitution og stressreduktion – forhøjet kortisol og hård træningsbelastning presser ofte lymfocyt-andelen ned.',
        'Sikr tilstrækkeligt med D-vitamin, zink, protein og søvn til immunforsvarets genopbygning.',
        'Følg udviklingen ved næste måling i en rolig træningsuge uden aktuel infektion.'
      ]
    },
    CREA: {
      title: 'Kreatinin',
      want: 'sænkes',
      unit: 'µmol/L',
      targetLabel: '70–92 µmol/L',
      tips: [
        'Drik godt med vand dagen før og om morgenen før blodprøven – let dehydrering hæver kreatinin kunstigt.',
        'Husk at stor muskelmasse, hård styrketræning dagen før og kreatintilskud naturligt øger kreatinin (overvej Cystatin C for ren nyrevurdering).',
        'Drøft altid forhøjet kreatinin og eGFR med din læge for at sikre god nyresundhed.'
      ]
    },
    VITD: {
      title: 'D-vitamin (25-OH)',
      want: 'øges',
      unit: 'nmol/L',
      targetLabel: '90–140 nmol/L',
      tips: [
        'Tag et dagligt D3-tilskud sammen med et fedtholdigt måltid (især fra oktober til april i Danmark).',
        'Kombinér gerne med magnesium og K2, som indgår i omsætningen af D-vitamin.',
        'Kontrollér niveauet igen efter 8–12 uger for at ramme det optimale spænd uden at overdosere.'
      ]
    },
    HBA1C: {
      title: 'HbA1c (langtidsblodsukker)',
      want: 'sænkes',
      unit: 'mmol/mol',
      targetLabel: '26–34 mmol/mol',
      tips: [
        'Kombinér ugentlig styrketræning med 2–3 timers Zone 2-træning for at øge insulinfølsomheden.',
        'Reducér flydende kalorier og raffinerede kulhydrater, og byg måltider op omkring protein, grøntsager og sunde fedtstoffer.',
        'Brug evt. en kort periode med CGM eller blodsukkermåling for at se, hvilke måltider der giver dig størst udsving.'
      ]
    },
    RHR: {
      title: 'Hvilepuls (RHR)',
      want: 'sænkes',
      unit: 'bpm',
      targetLabel: '< 58 bpm',
      tips: [
        'Byg 2–4 timers rolig Zone 2-konditionstræning ind om ugen for at øge hjertets slagvolumen.',
        'Undgå alkohol og tunge måltider de sidste 3 timer før sengetid – det sænker ofte natlig hvilepuls med 3–6 slag/min.',
        'Hold faste sengetider og sørg for god væske- og elektrolytbalance.'
      ]
    },
    HRV: {
      title: 'HRV (RMSSD)',
      want: 'øges',
      unit: 'ms',
      targetLabel: '> 60 ms',
      tips: [
        'Skab en tydelig balance mellem hårde træningspas og rolige restitutionsdage.',
        'Brug 5–10 minutters rolig vejrtrækning (fx 4 sek. ind / 6 sek. ud) om aftenen for at aktivere det parasympatiske nervesystem.',
        'Prioritér konsistent søvn og begræns alkohol, som er en af de hurtigste måder at løfte HRV på.'
      ]
    }
  };

  function fmtDa(val, dec = 1) {
    if (!Number.isFinite(val)) return '–';
    return Number(val).toLocaleString('da-DK', { minimumFractionDigits: 0, maximumFractionDigits: dec });
  }

  /**
   * Beregner de vigtigste drivere for biologisk alder (PhenoAge) + selvindtastede nøgletal (RHR, HRV).
   * Markører i excludedCodes (fx CREA ved kreatintilskud) springes over, så andre reelle markører prioriteres.
   */
  function buildOptimizationGuide({ age, phenoAge, bloodMap, profile = {}, excludedCodes = [] }) {
    const excludedSet = new Set((excludedCodes || []).map((c) => String(c || '').toUpperCase()));
    const drivers = [];

    if (Number.isFinite(age) && Number.isFinite(phenoAge) && bloodMap) {
      const get = (k) => (Number.isFinite(bloodMap[k]) ? bloodMap[k] : NaN);
      const crp = get('CRP');
      const targets = [
        { code: 'ALB', cur: get('ALB'), opt: 45.0, coef: -0.0336 },
        { code: 'CREA', cur: get('CREA'), opt: 78.0, coef: 0.0095 },
        { code: 'GLU', cur: get('GLU'), opt: 4.6, coef: 0.1953 },
        { code: 'CRP', cur: Number.isFinite(crp) ? Math.log(Math.max(0.01, crp / 10)) : NaN, rawCur: crp, opt: Math.log(0.05), coef: 0.0954 },
        { code: 'LYMP%', cur: get('LYMP%'), opt: 34.0, coef: -0.0120 },
        { code: 'MCV', cur: get('MCV'), opt: 88.0, coef: 0.0268 },
        { code: 'RDW-CV', cur: get('RDW-CV'), opt: 12.2, coef: 0.3306 },
        { code: 'ALP', cur: get('ALP'), opt: 65.0, coef: 0.00188 },
        { code: 'WBC', cur: get('WBC'), opt: 4.8, coef: 0.0554 }
      ];

      const ranked = targets
        .filter((t) => Number.isFinite(t.cur) && !excludedSet.has(t.code.toUpperCase()))
        .map((t) => ({
          code: t.code,
          impact: (t.cur - t.opt) * t.coef,
          currentValue: t.rawCur !== undefined ? t.rawCur : t.cur
        }))
        .filter((x) => x.impact > 0.015)
        .sort((a, b) => b.impact - a.impact);

      ranked.slice(0, 2).forEach((item) => {
        const g = ACTION_GUIDES[item.code];
        if (g) {
          drivers.push({
            code: item.code,
            title: g.title,
            want: g.want,
            currentDisplay: `${fmtDa(item.currentValue, 2)} ${g.unit}`,
            targetDisplay: g.targetLabel,
            urgent: item.impact > 0.12,
            tips: g.tips
          });
        }
      });
    }

    // Suppler med HbA1c eller VitD hvis de er udenfor optimal og vi har plads i guiden
    if (bloodMap && drivers.length < 2) {
      if (Number.isFinite(bloodMap.HBA1C) && bloodMap.HBA1C > 34 && !excludedSet.has('HBA1C')) {
        const g = ACTION_GUIDES.HBA1C;
        drivers.push({ code: 'HBA1C', title: g.title, want: g.want, currentDisplay: `${fmtDa(bloodMap.HBA1C, 1)} ${g.unit}`, targetDisplay: g.targetLabel, urgent: bloodMap.HBA1C >= 39, tips: g.tips });
      } else if (Number.isFinite(bloodMap.VITD) && bloodMap.VITD < 75 && !excludedSet.has('VITD')) {
        const g = ACTION_GUIDES.VITD;
        drivers.push({ code: 'VITD', title: g.title, want: g.want, currentDisplay: `${fmtDa(bloodMap.VITD, 0)} ${g.unit}`, targetDisplay: g.targetLabel, urgent: bloodMap.VITD < 50, tips: g.tips });
      }
    }

    // Suppler med Hvilepuls og HRV
    const rhr = parseFloat(profile.rhr);
    if (Number.isFinite(rhr) && rhr > 62 && drivers.length < 3) {
      const g = ACTION_GUIDES.RHR;
      drivers.push({ code: 'RHR', title: g.title, want: g.want, currentDisplay: `${fmtDa(rhr, 0)} ${g.unit}`, targetDisplay: g.targetLabel, urgent: rhr >= 75, tips: g.tips });
    }

    const hrv = parseFloat(profile.hrv);
    if (Number.isFinite(hrv) && hrv < 48 && drivers.length < 3) {
      const g = ACTION_GUIDES.HRV;
      drivers.push({ code: 'HRV', title: g.title, want: g.want, currentDisplay: `${fmtDa(hrv, 0)} ${g.unit}`, targetDisplay: g.targetLabel, urgent: hrv < 30, tips: g.tips });
    }

    const skippedNote = excludedSet.size > 0
      ? ` (Der er taget højde for udeladte/tilskudspåvirkede målinger: ${[...excludedSet].join(', ')}.)`
      : '';

    let summarySentence = '';
    if (Number.isFinite(phenoAge) && drivers.length > 0) {
      const diff = +(phenoAge - age).toFixed(1);
      const diffTxt = diff <= 0 ? `${fmtDa(Math.abs(diff), 1)} år yngre end din alder` : `+${fmtDa(diff, 1)} år over din alder`;
      const parts = drivers.map((d) => `${d.title} bør ${d.want}`).join(' og ');
      summarySentence = `Din biologiske alder er ${fmtDa(phenoAge, 1)} år (${diffTxt}). Hvis du vil optimere på dette, er de største reelle løftestænger lige nu, at ${parts} – her er tre konkrete ting du kan gøre for hver:${skippedNote}`;
    } else if (Number.isFinite(phenoAge)) {
      summarySentence = `Din biologiske alder er ${fmtDa(phenoAge, 1)} år, og alle dine relevante PhenoAge-markører ligger allerede tæt på eller i det optimale område.${skippedNote}`;
    }

    return { summarySentence, drivers };
  }

  global.OptimizationGuide = { ACTION_GUIDES, buildOptimizationGuide };
})(typeof window !== 'undefined' ? window : globalThis);
