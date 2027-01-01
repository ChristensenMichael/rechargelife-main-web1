/**
 * RechargeLife Lab — Unified Frontend Parser (PDF, billeder, Excel, CSV)
 * Genbruger Bonfri's localStorage-nøgle ('bonfri_app_token_v1') og header ('X-Bonfri-Token').
 */
(function (global) {
  'use strict';

  const DEFAULT_CONFIG = {
    WORKER_URL: 'https://rechargelife-blood-ai.mic-christensen.workers.dev',
    TOKEN_STORAGE_KEY: 'bonfri_app_token_v1',
    IMAGE_MAX_PX: 1600,
    IMAGE_QUALITY: 0.82,
    MAX_PDF_MB: 10
  };

  function getAppToken(key = DEFAULT_CONFIG.TOKEN_STORAGE_KEY) {
    try {
      return (localStorage.getItem(key) || '').trim();
    } catch (_) {
      return '';
    }
  }

  function compressImageToBase64(file, maxPx = DEFAULT_CONFIG.IMAGE_MAX_PX, quality = DEFAULT_CONFIG.IMAGE_QUALITY) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Kunne ikke læse billedfilen.'));
      reader.onload = (e) => {
        const img = new Image();
        img.onerror = () => reject(new Error('Ugyldigt billedformat.'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxPx || height > maxPx) {
            if (width > height) {
              height = Math.round((height * maxPx) / width);
              width = maxPx;
            } else {
              width = Math.round((width * maxPx) / height);
              height = maxPx;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', quality);
          resolve({ base64: dataUrl.split(',')[1], mimeType: 'image/jpeg' });
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function readPdfAsBase64(file, maxMb = DEFAULT_CONFIG.MAX_PDF_MB) {
    return new Promise((resolve, reject) => {
      if (file.size > maxMb * 1024 * 1024) {
        reject(new Error(`PDF-filen er større end ${maxMb} MB.`));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Kunne ikke læse PDF-filen.'));
      reader.onload = (e) => {
        resolve({
          base64: String(e.target.result).split(',')[1],
          mimeType: 'application/pdf'
        });
      };
      reader.readAsDataURL(file);
    });
  }

  async function extractFilePayload(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();

    if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
      return { textContent: await file.text() };
    }

    if (ext === 'xlsx' || ext === 'xls') {
      if (typeof global.XLSX === 'undefined') {
        throw new Error('SheetJS (XLSX) er ikke indlæst på siden. Tilføj SheetJS CDN-script for at læse Excel-filer.');
      }
      const buffer = await file.arrayBuffer();
      const workbook = global.XLSX.read(buffer, { type: 'array' });
      const textContent = workbook.SheetNames
        .map((sheetName) => `--- Fane: ${sheetName} ---\n` + global.XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName]))
        .join('\n\n');
      return { textContent };
    }

    if (ext === 'pdf' || file.type === 'application/pdf') {
      return await readPdfAsBase64(file);
    }

    if (file.type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'heic'].includes(ext)) {
      return await compressImageToBase64(file);
    }

    throw new Error(`Filtypen ".${ext}" understøttes ikke endnu.`);
  }

  async function parseBloodTestFile(file, options = {}) {
    const workerUrl = (options.workerUrl || DEFAULT_CONFIG.WORKER_URL).replace(/\/+$/, '');
    const token = options.token || getAppToken(options.tokenStorageKey);

    if (!token) {
      throw new Error('Adgangskode mangler (bonfri_app_token_v1 i localStorage).');
    }

    const filePayload = await extractFilePayload(file);

    const res = await fetch(workerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bonfri-Token': token
      },
      body: JSON.stringify({
        action: 'extract',
        ...filePayload
      })
    });

    const json = await res.json().catch(() => ({}));
    if (res.status === 401) {
      throw new Error('Forkert adgangskode (401 Unauthorized).');
    }
    if (!res.ok || !json.ok || !json.data) {
      throw new Error(json.error || `AI-udtræk fejlede (HTTP ${res.status})`);
    }

    return json.data;
  }

  async function requestAiSynthesis(summaryPayload, options = {}) {
    const workerUrl = (options.workerUrl || DEFAULT_CONFIG.WORKER_URL).replace(/\/+$/, '');
    const token = options.token || getAppToken(options.tokenStorageKey);

    if (!token) {
      throw new Error('Adgangskode mangler (bonfri_app_token_v1 i localStorage).');
    }

    const res = await fetch(workerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bonfri-Token': token
      },
      body: JSON.stringify({
        action: 'synthesize',
        summary: summaryPayload
      })
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok || !json.data) {
      throw new Error(json.error || `AI-syntese fejlede (HTTP ${res.status})`);
    }

    return json.data;
  }

  const api = {
    DEFAULT_CONFIG,
    getAppToken,
    parseBloodTestFile,
    requestAiSynthesis
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    global.BloodParser = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
