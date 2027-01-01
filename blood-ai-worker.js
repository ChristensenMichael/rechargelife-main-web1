/**
 * Cloudflare Worker: RechargeLife Lab AI-proxy (Gemini 3.5 Flash-Lite)
 * Genbruger sikkerheds- og token-mønsteret fra Bonfri (X-Bonfri-Token / BONFRI_TOKEN).
 * Understøtter MULTI-DATO udtræk (alle datoer i Pandonias Complete Results) samt
 * kontekstbevidst AI-syntese, der tager højde for kosttilskud (fx kreatin) og udeladte markører.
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
    dates: { type: 'ARRAY', items: { type: 'STRING' } },
    markers: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          code: { type: 'STRING' },
          unit: { type: 'STRING' },
          opt_min: { type: 'NUMBER', nullable: true },
          opt_max: { type: 'NUMBER', nullable: true },
          ref_min: { type: 'NUMBER', nullable: true },
          ref_max: { type: 'NUMBER', nullable: true },
          values: { type: 'ARRAY', items: { type: 'NUMBER', nullable: true } },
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
Du modtager beregnede, anonymiserede blodprøvedata, krops-/restitutionsdata samt oplysninger om kosttilskud og markører, som brugeren har markeret som udeladt/påvirket af tilskud.
Regler:
- Skriv på klart, professionelt dansk med dansk decimalnotation (komma, f.eks. 1,5).
- Stil ALDRIG diagnoser og ordinér ikke medicin.
- VIGTIGT OM KOSTTILSKUD OG UDELADTE MARKØRER:
  * Hvis en markør har "excluded_from_score: true" eller tydeligt er påvirket af brugerens oplyste kontekst (f.eks. forhøjet Kreatinin/Crea ved kreatintilskud, forhøjet AST/CK ved hård træning <48t, eller TSH/T ved højdosis biotin):
    - Brug ALDRIG denne markør som et af de primære optimeringspunkter i "optimization_guides".
    - Nævn den højst kort i én neutral sætning i overblikket som en forventelig effekt af tilskuddet/træningen.
    - Vægt i stedet brugerens ØVRIGE, uafhængige blodtal og nøgletal (f.eks. lipider, blodsukker, inflammation, albumin, blodceller, hvilepuls, HRV, kropsmål) højere, og byg dine 2–3 konkrete 3-punkts optimeringsguider omkring DEM.
- Ved reelle (ikke-udeladte) værdier udenfor klinisk referenceinterval ("out"), anbefal altid roligt at drøfte dem med egen læge.
- Spot meningsfulde sammenhænge på tværs af markører.
- Returner KUN gyldig JSON efter det angivne skema.
`;

const SYNTHESIS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    headline: { type: 'STRING' },
    executive_summary: { type: 'STRING' },
    optimization_guides: {
      type: 'ARRAY',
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
  required: ['headline', 'executive_summary', 'optimization_guides', 'cross_marker_patterns', 'strengths', 'medical_disclaimer_note']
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
  if (!res.ok) throw new Error(payload?.error?.message || `Gemini API fejl (${res.status})`);
  if (payload?.candidates?.[0]?.finishReason === 'MAX_TOKENS') {
    throw new Error('Dokumentet overskred outputgrænsen (MAX_TOKENS). Prøv evt. at uploade færre sider.');
  }
  const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Tomt svar fra Gemini');
  return JSON.parse(text);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const corsHeaders = getCorsHeaders(origin);

    if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ ok: false, error: 'Method Not Allowed' }), { status: 405, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const expectedToken = env.BONFRI_TOKEN || env.APP_TOKEN;
    const providedToken = request.headers.get('X-Bonfri-Token') || '';
    if (!expectedToken || providedToken !== expectedToken) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    try {
      const body = await request.json();
      const action = body.action || 'extract';

      if (action === 'synthesize') {
        if (!body.summary) {
          return new Response(JSON.stringify({ ok: false, error: 'Mangler beregnet summary til syntese' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
        const parts = [{ text: `Lav en sammenhængende, handlingsorienteret biomarkør-analyse med konkrete 3-punkts optimeringsguider. Tag højde for brugerens oplyste kosttilskud og udeladte markører, og fokusér rådgivningen på de øvrige, mere betydningsfulde målinger:\n\n${JSON.stringify(body.summary)}` }];
        const data = await callGemini(env.GEMINI_API_KEY, SYNTHESIS_SYSTEM_PROMPT, parts, SYNTHESIS_SCHEMA, 0.25);
        return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      const parts = [];
      if (body.textContent) {
        parts.push({ text: `Udtræk alle måledatoer og blodprøvemarkører med værdier, enheder, optimal- og referenceintervaller fra følgende tabel/tekst:\n\n${body.textContent}` });
      } else if (body.base64 && body.mimeType) {
        parts.push({ text: 'Find den samlede resultattabel (f.eks. "Complete Results") og udtræk alle måledatoer samt alle biomarkører med værdier, enheder, optimal- og referenceintervaller.' });
        parts.push({ inline_data: { mime_type: body.mimeType, data: body.base64 } });
      } else {
        return new Response(JSON.stringify({ ok: false, error: 'Mangler fildata (base64 + mimeType) eller textContent' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      const data = await callGemini(env.GEMINI_API_KEY, EXTRACT_SYSTEM_PROMPT, parts, EXTRACT_SCHEMA, 0.1);
      return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: err.message || 'Intern fejl' }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
  }
};
