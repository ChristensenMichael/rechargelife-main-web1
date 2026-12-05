const fs = require('fs');
const path = require('path');

const PARTIALS_DIR = path.join(__dirname, '_partials');
const TARGET_FILES = [
    "index.html",
    "404.html",
    "behandlinger.html",
    "hvad-er-hbot.html",
    "om-os.html",
    "priser.html",
    "faq.html",
    "hbot-tjek.html",
    "hbot-forloebsguide.html"
    ];

function loadPartial(name) {
  const filePath = path.join(PARTIALS_DIR, `${name}.html`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Mangler partial: ${filePath}`);
  }
  return fs.readFileSync(filePath, 'utf8').trim();
}

for (const relPath of TARGET_FILES) {
  const fullPath = path.join(__dirname, relPath);
  if (!fs.existsSync(fullPath)) continue;

  let html = fs.readFileSync(fullPath, 'utf8');
  const pattern = /<!--\s*PARTIAL:([a-z0-9_-]+)\s*-->[\s\S]*?<!--\s*\/PARTIAL:\1\s*-->/gi;

  let count = 0;
  html = html.replace(pattern, (_, name) => {
    count++;
    const content = loadPartial(name);
    return `<!-- PARTIAL:${name} -->\n${content}\n<!-- /PARTIAL:${name} -->`;
  });

  if (count > 0) {
    fs.writeFileSync(fullPath, html, 'utf8');
    console.log(`Opdateret ${relPath} (${count} partial(s))`);
  }
}