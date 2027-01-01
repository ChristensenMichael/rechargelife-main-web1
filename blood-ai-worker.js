/**
 * Cloudflare Worker: RechargeLife Lab AI-proxy (Gemini 3.5 Flash-Lite)
 * Genbruger sikkerheds- og token-mønsteret fra Bonfri (X-Bonfri-Token / BONFRI_TOKEN).
 * Understøtter MULTI-DATO udtræk (f.eks. alle 6 datoer i Pandonias Complete Results) i et kompakt JSON-skema,
 * så outputtet aldrig afkortes, plus konkret 3-punkts optimeringsguiding ved AI-syntese.
 */

const MODEL_ID = 'gemini-3.5-flash-lite';

const ALLOWED_ORIGINS = [
  'https://rechargelife.dk',
  'https://lab.rechargelife.dk',
  'http://localhost:5500',
  'http://127.0.0.1:5500'
];

const EXTRACT_SYSTEM_PROMPT = `
Du er en præcis klinisk data-ekstraktor til blodprøveresultater (PDF, billeder, Excel, CSV).
Regler:
- Returner KUN gyldig, kompakt JSON efter det angivne skema.
- Ignorer og udelad ALTID personoplysninger (navn, CPR-nummer, adresse, rekvirent).
- MULTI-DATO TABELLER (f.eks. Pandonia "Complete Results" på sidste side):
  * Find den samlede resultattabel ("Complete Results" / oversigtstabel) hvis den findes, og IGNORÉR grafer og gentagelser på de øvrige sider.
  * Udtræk ALLE måledatoer i tabellens kolonneoverskrifter i rækkefølge i arrayet "dates" (format YYYY-MM-DD).
  * For hver biomarkør i tabellen: udtræk én række med "code" (f.eks. ALB, GLU, VitD, HbA1c, Crea, LYMP%), "unit", "opt_min", "opt_max", "ref_min", "ref_max" og et "values"-array med præcis samme længde som "dates" (brug null for tomme celler).
  * Spring rækker over, hvor ALLE værdier er tomme/null.
- ENKELT-DATO RAPPORTER (f.eks. Sundhed.dk, Fürst, billede):
  * Sæt "dates" til et array med én dato ["YYYY-MM-DD"] og "values" til et array med én talværdi [2.4].
- Hver biomarkør må KUN optræde én gang i "markers" (ingen dubletter).
- Brug punktum som decimaltegn (f.eks. 2.4). Hvis en værdi har "<" eller ">" foran (f.eks. "<0,5"), udtræk tallet (0.5) og sæt confidence til "medium".
- Sæt confidence til "low", hvis tal, enhed eller decimaltegn er utydeligt.
`;

const EXTRACT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    lab_source: { type: 'STRING', description: 'F.eks. Pandonia, Sundhed.dk, Fürst, Ukendt' },
    dates: {
      type: 'ARRAY',
      description: 'Alle måledatoer i tabellen i YYYY-MM-DD rækkefølge',
      items: { type: 'STRING' }
    },
    markers: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          code: { type: 'STRING', description: 'Kort kode eller navn, f.eks. ALB, GLU, VitD, LDL, Crea' },
          unit: { type: 'STRING' },
          opt_min: { type: 'NUMBER', nullable: true },
          opt_max: { type: 'NUMBER', nullable: true },
          ref_min: { type: 'NUMBER', nullable: true },
          ref_max: { type: 'NUMBER', nullable: true },
          values: {
            type: 'ARRAY',
            description: 'Samme længde og rækkefølge som dates; null hvis tom celle',
            items: { type: 'NUMBER', nullable: true }
          },
          confidence: { type: 'STRING', enum: ['high', 'medium', 'low'] }
        },
        required: ['code', 'unit', 'values', 'confidence']
      }
    }
  },
  required: ['dates', 'markers']
};

const SYNTHESIS_SYSTEM_PROMPT = `
Du er en videnskabeligt funderet, pædagogisk biomarkør-formidler for RechargeLife.
Du modtager allerede beregnede, anonymiserede blodprøvedata og krops-/restitutionsdata (uden personoplysninger).
Regler:
- Skriv på klart, professionelt dansk med dansk decimalnotation (komma, f.eks. 1,5).
- Stil ALDRIG diagnoser og ordinér ikke medicin.
- Ved værdier udenfor klinisk referenceinterval ("out_of_range"), anbefal altid roligt at drøfte dem med egen læge.
- Spot meningsfulde sammenhænge på tværs af markører (f.eks. lipider + blodsukker, inflammation + albumin/ferritin, hvilepuls/HRV + restitution).
- For de 2–3 vigtigste optimeringspunkter (inkl. biologisk alder hvis data findes): angiv tydeligt hvilken blodværdi eller måling der bør "øges" eller "sænkes", og giv præcis 3 konkrete, realistiske livsstilsgreb (søvn, træning, kost, restitution).
- Returner KUN gyldig JSON efter det angivne skema.
`;

const SYNTHESIS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    headline: { type: 'STRING', description: 'Kort, konkret overskrift på 1 linje' },
    executive_summary: { type: 'STRING', description: 'Samlet overblik på 3–4 sætninger inkl. biologisk alder hvis oplyst' },
    optimization_guides: {
      type: 'ARRAY',
      description: 'De 2-3 vigtigste markører at optimere med præcis 3 konkrete handlinger for hver',
      items: {
        type: 'OBJECT',
        properties: {
          marker_name: { type: 'STRING' },
          direction: { type: 'STRING', enum: ['øges', 'sænkes'] },
          why_it_matters: { type: 'STRING' },
          three_actions: { type: 'ARRAY', items: { type: 'STRING' } }
        },
        required: ['marker_name', 'direction', 'why_it_matters', 'three_actions']
      }
    },
    cross_marker_patterns: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          involved_markers: { type: 'ARRAY', items: { type: 'STRING' } },
          insight: { type: 'STRING' }
        },
        required: ['title', 'involved_markers', 'insight']
      }
    },
    strengths: { type: 'ARRAY', items: { type: 'STRING' } },
    medical_disclaimer_note: { type: 'STRING' }
  },
  required: [
    'headline',
    'executive_summary',
    'optimization_guides',
    'cross_marker_patterns',
    'strengths',
    'medical_disclaimer_note'
  ]
};

function getCorsHeaders(origin) {
  const allowOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Bonfri-Token'
  };
}

async function callGemini(apiKey, systemPrompt, parts, responseSchema, temperature = 0.1) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL_ID}:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature,
        maxOutputTokens: 8192,
        response_mime_type: 'application/json',
        response_schema: responseSchema
      }
    })
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error?.message || `Gemini API fejl (${res.status})`);
  }

  const finishReason = payload?.candidates?.[0]?.finishReason;
  if (finishReason === 'MAX_TOKENS') {
    throw new Error('Dokumentet overskred outputgrænsen (MAX_TOKENS). Prøv evt. at uploade færre sider.');
  }

  const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Tomt svar fra Gemini');
  }

  return JSON.parse(text);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const corsHeaders = getCorsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ ok: false, error: 'Method Not Allowed' }), {
        status: 405,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const expectedToken = env.BONFRI_TOKEN || env.APP_TOKEN;
    const providedToken = request.headers.get('X-Bonfri-Token') || '';
    if (!expectedToken || providedToken !== expectedToken) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    try {
      const body = await request.json();
      const action = body.action || 'extract';

      if (action === 'synthesize') {
        if (!body.summary) {
          return new Response(JSON.stringify({ ok: false, error: 'Mangler beregnet summary til syntese' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        const parts = [
          {
            text: `Lav en sammenhængende, handlingsorienteret biomarkør-analyse med konkrete 3-punkts optimeringsguider ud fra disse beregnede data:\n\n${JSON.stringify(body.summary)}`
          }
        ];
        const data = await callGemini(env.GEMINI_API_KEY, SYNTHESIS_SYSTEM_PROMPT, parts, SYNTHESIS_SCHEMA, 0.25);
        return new Response(JSON.stringify({ ok: true, data }), {
          status: 200,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const parts = [];
      if (body.textContent) {
        parts.push({
          text: `Udtræk alle måledatoer og blodprøvemarkører med værdier, enheder, optimal- og referenceintervaller fra følgende tabel/tekst:\n\n${body.textContent}`
        });
      } else if (body.base64 && body.mimeType) {
        parts.push({
          text: 'Find den samlede resultattabel (f.eks. "Complete Results") og udtræk alle måledatoer samt alle biomarkører med værdier, enheder, optimal- og referenceintervaller.'
        });
        parts.push({
          inline_data: {
            mime_type: body.mimeType,
            data: body.base64
          }
        });
      } else {
        return new Response(JSON.stringify({ ok: false, error: 'Mangler fildata (base64 + mimeType) eller textContent' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const data = await callGemini(env.GEMINI_API_KEY, EXTRACT_SYSTEM_PROMPT, parts, EXTRACT_SCHEMA, 0.1);
      return new Response(JSON.stringify({ ok: true, data }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: err.message || 'Intern fejl' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
  }
};
