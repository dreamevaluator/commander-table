// Card data lookup via the Scryfall API, with a local JSON cache.
// The cache file (cards-cache.json) sits next to this file and is keyed by
// lowercase card name, so a deck only hits the network the first time.
const fs = require('fs');
const path = require('path');

const CACHE_PATH = path.join(__dirname, 'cards-cache.json');
let cache = {};
try {
  cache = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
} catch {
  cache = {};
}

let saveTimer = null;
function saveCacheSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFile(CACHE_PATH, JSON.stringify(cache, null, 1), () => {});
  }, 500);
}

// Scryfall asks for ~50-100ms between requests; serialize network fetches.
let fetchChain = Promise.resolve();
function politeFetch(url) {
  const run = fetchChain.then(async () => {
    await new Promise((r) => setTimeout(r, 80));
    return fetch(url, { headers: { 'User-Agent': 'commander-table/0.1 (personal project)' } });
  });
  fetchChain = run.catch(() => {});
  return run;
}

function placeholder(name) {
  return {
    name,
    mana_cost: '',
    type_line: 'Card (data unavailable)',
    oracle_text: 'Card data could not be loaded from Scryfall.',
    image: null,
    placeholder: true,
  };
}

function shape(data) {
  const img = data.image_uris || (data.card_faces && data.card_faces[0].image_uris) || {};
  return {
    name: data.name,
    mana_cost: data.mana_cost || '',
    type_line: data.type_line || '',
    oracle_text: data.oracle_text || (data.card_faces ? data.card_faces.map((f) => f.oracle_text || '').join('\n//\n') : ''),
    image: img.normal || img.small || null,
  };
}

// Returns card data for an exact card name. Never throws: on any failure it
// returns a placeholder so deck loading can continue offline.
async function getCard(name) {
  const key = name.trim().toLowerCase();
  if (cache[key]) return cache[key];
  try {
    const res = await politeFetch('https://api.scryfall.com/cards/named?exact=' + encodeURIComponent(name.trim()));
    if (!res.ok) throw new Error('Scryfall HTTP ' + res.status);
    const card = shape(await res.json());
    cache[key] = card;
    saveCacheSoon();
    return card;
  } catch (err) {
    console.warn('Scryfall lookup failed for "' + name + '":', err.message);
    return placeholder(name);
  }
}

module.exports = { getCard };
