// Commander Table v1 scaffold: a tiny room server for up to 4 players.
// Plain Node http for the page + the `ws` package for live game state.
// The server is the single source of truth. A client only ever receives its
// OWN hand; other players' hands and libraries are sent as counts only.
//
// What this is: core table mechanics (zones, tapping, counters, life,
// commander damage, poison, turns). What it is NOT: a rules engine.
// Card-specific effects and legality checks are not implemented (see README).

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');
const { getCard } = require('./scryfall');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = __dirname;
const DEFAULT_DECK_PATH = path.join(__dirname, 'counter-blitz.txt');

// ---------------------------------------------------------------- rooms/state

const rooms = new Map(); // code -> room

function newCode() {
  let code;
  do {
    code = crypto.randomBytes(3).toString('hex').toUpperCase(); // 6 chars
  } while (rooms.has(code));
  return code;
}

function emptyPlayer(seat, name) {
  return {
    seat,
    name: name || 'Player ' + (seat + 1),
    token: crypto.randomBytes(8).toString('hex'),
    connected: false,
    life: 40,
    poison: 0,
    commanderDamageFrom: {}, // seat -> damage taken from that seat's commander
    commanderCasts: 0, // times the commander has been cast (drives commander tax)
    zones: { library: [], hand: [], battlefield: [], graveyard: [], exile: [], command: null },
  };
}

function newRoom() {
  const code = newCode();
  const room = {
    code,
    seats: [null, null, null, null],
    started: false,
    turnSeat: 0,
    phase: 'Main',
    log: [],
  };
  rooms.set(code, room);
  return room;
}

function roomLog(room, text) {
  room.log.push(text);
  if (room.log.length > 60) room.log.shift();
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// ------------------------------------------------------------- deck loading

// Parses lines like "1 Card Name" or just "Card Name". Lines starting with
// "#" are comments, except "# Commander: Name" which names the commander.
// A trailing *CMDR* on a line also marks the commander.
function parseDecklist(text) {
  let commanderName = null;
  const entries = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const m = line.match(/commander\s*:\s*(.+)$/i);
      if (m) commanderName = m[1].trim();
      continue;
    }
    let body = line;
    if (/\*CMDR\*/i.test(body)) {
      body = body.replace(/\*CMDR\*/gi, '').trim();
      const m = body.match(/^(?:(\d+)\s*[xX]?\s+)?(.+)$/);
      if (m) commanderName = m[2].trim();
    }
    const m = body.match(/^(?:(\d+)\s*[xX]?\s+)?(.+)$/);
    if (!m) continue;
    const count = Math.min(parseInt(m[1] || '1', 10) || 1, 30);
    entries.push({ count, name: m[2].trim() });
  }
  return { entries, commanderName };
}

let instanceSeq = 1;
function makeInstance(cardData) {
  return {
    id: 'c' + instanceSeq++,
    name: cardData.name,
    mana_cost: cardData.mana_cost,
    type_line: cardData.type_line,
    oracle_text: cardData.oracle_text,
    image: cardData.image,
    tapped: false,
    counters: {}, // e.g. { "+1/+1": 3 }
  };
}

async function loadDeck(player, text, onProgress) {
  const { entries, commanderName } = parseDecklist(text);
  const cards = [];
  for (let i = 0; i < entries.length; i++) {
    const { count, name } = entries[i];
    const data = await getCard(name);
    for (let j = 0; j < count; j++) cards.push(makeInstance(data));
    if (onProgress) onProgress(i + 1, entries.length);
  }
  player.zones = { library: [], hand: [], battlefield: [], graveyard: [], exile: [], command: null };
  player.commanderCasts = 0;
  // Pull the commander out of the library into the command zone.
  if (commanderName) {
    const idx = cards.findIndex((c) => c.name.toLowerCase() === commanderName.toLowerCase());
    if (idx >= 0) player.zones.command = cards.splice(idx, 1)[0];
  }
  shuffle(cards);
  player.zones.library = cards;
  return { total: cards.length + (player.zones.command ? 1 : 0), commander: player.zones.command ? player.zones.command.name : null };
}

// ------------------------------------------------------------- state views

// Build the state one specific viewer is allowed to see.
function stateFor(room, viewerSeat) {
  return {
    code: room.code,
    started: room.started,
    turnSeat: room.turnSeat,
    phase: room.phase,
    log: room.log.slice(-15),
    you: viewerSeat,
    players: room.seats.map((p) => {
      if (!p) return null;
      const mine = p.seat === viewerSeat;
      return {
        seat: p.seat,
        name: p.name,
        connected: p.connected,
        life: p.life,
        poison: p.poison,
        commanderDamageFrom: p.commanderDamageFrom,
        commanderCasts: p.commanderCasts,
        libraryCount: p.zones.library.length,
        graveyard: p.zones.graveyard,
        exile: p.zones.exile,
        battlefield: p.zones.battlefield,
        command: p.zones.command,
        // Private zones: full contents only for the owner, counts for others.
        hand: mine ? p.zones.hand : null,
        handCount: p.zones.hand.length,
      };
    }),
  };
}

// ------------------------------------------------------------------ actions

function findCard(player, zone, cardId) {
  if (zone === 'command') return player.zones.command && player.zones.command.id === cardId ? player.zones.command : null;
  const arr = player.zones[zone] || [];
  return arr.find((c) => c.id === cardId) || null;
}

function removeCard(player, zone, cardId) {
  if (zone === 'command') {
    const c = player.zones.command;
    if (c && c.id === cardId) { player.zones.command = null; return c; }
    return null;
  }
  const arr = player.zones[zone] || [];
  const i = arr.findIndex((c) => c.id === cardId);
  return i >= 0 ? arr.splice(i, 1)[0] : null;
}

function applyAction(room, player, msg) {
  const z = player.zones;
  switch (msg.action) {
    case 'draw': {
      if (!z.library.length) {
        roomLog(room, player.name + ' tried to draw, but the library is empty (deck still loading or not loaded).');
        break;
      }
      const n = Math.min(msg.count || 1, 20);
      for (let i = 0; i < n && z.library.length; i++) z.hand.push(z.library.pop());
      break;
    }
    case 'shuffle':
      shuffle(z.library);
      break;
    case 'move': { // move one of MY cards between zones
      const card = removeCard(player, msg.from, msg.cardId);
      if (!card) break;
      card.tapped = false;
      if (msg.to === 'command') z.command = card; else z[msg.to].push(card);
      if (msg.from === 'command' && msg.to === 'battlefield') player.commanderCasts++;
      roomLog(room, player.name + ' moved ' + card.name + ' to ' + msg.to + '.');
      break;
    }
    case 'tap': {
      const card = findCard(player, 'battlefield', msg.cardId);
      if (card) card.tapped = !card.tapped;
      break;
    }
    case 'counter': {
      const card = findCard(player, 'battlefield', msg.cardId);
      if (card) {
        const cur = card.counters['+1/+1'] || 0;
        const next = Math.max(0, cur + (msg.delta || 0));
        if (next) card.counters['+1/+1'] = next; else delete card.counters['+1/+1'];
      }
      break;
    }
    case 'life':
      player.life += msg.delta || 0;
      break;
    case 'poison':
      player.poison = Math.max(0, player.poison + (msg.delta || 0));
      break;
    case 'commander_damage': {
      // Damage TO me FROM another seat's commander: hits my life and the matrix.
      const dmg = Math.max(0, msg.amount || 0);
      const from = String(msg.fromSeat);
      player.commanderDamageFrom[from] = (player.commanderDamageFrom[from] || 0) + dmg;
      player.life -= dmg;
      roomLog(room, player.name + ' took ' + dmg + ' commander damage from seat ' + (msg.fromSeat + 1) + '.');
      break;
    }
    case 'phase':
      if (player.seat === room.turnSeat) room.phase = String(msg.phase || 'Main');
      break;
    case 'end_turn': {
      if (player.seat !== room.turnSeat) break;
      // Pass to the next seated player; untap their battlefield (core mechanic).
      let passed = false;
      for (let step = 1; step <= 4; step++) {
        const next = (room.turnSeat + step) % 4;
        if (room.seats[next]) {
          room.turnSeat = next;
          room.phase = 'Main';
          room.seats[next].zones.battlefield.forEach((c) => (c.tapped = false));
          roomLog(room, 'Turn passes to ' + room.seats[next].name + ' (untapped).');
          passed = true;
          break;
        }
      }
      if (!passed) {
        // Solo table (only one player seated): a turn still ends, so untap
        // and start a fresh turn for the same player instead of doing nothing.
        room.phase = 'Main';
        player.zones.battlefield.forEach((c) => (c.tapped = false));
        roomLog(room, 'Turn passes back to ' + player.name + ' (only player seated, untapped).');
      }
      break;
    }
  }
}

function startGame(room) {
  room.started = true;
  const seated = room.seats.filter(Boolean);
  for (const p of seated) {
    // Reset zones but keep the loaded library; commander back to command zone.
    const all = [...p.zones.library, ...p.zones.hand, ...p.zones.battlefield, ...p.zones.graveyard, ...p.zones.exile];
    p.zones.hand = []; p.zones.battlefield = []; p.zones.graveyard = []; p.zones.exile = [];
    p.life = 40; p.poison = 0; p.commanderDamageFrom = {}; p.commanderCasts = 0;
    shuffle(all);
    p.zones.library = all;
    for (let i = 0; i < 7 && p.zones.library.length; i++) p.zones.hand.push(p.zones.library.pop());
  }
  room.turnSeat = seated.length ? seated[0].seat : 0;
  room.phase = 'Main';
  roomLog(room, 'Game started. Everyone draws 7.');
}

// --------------------------------------------------------------------- http

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
const httpServer = http.createServer((req, res) => {
  if (req.url === '/api/default-deck') {
    fs.readFile(DEFAULT_DECK_PATH, 'utf8', (err, text) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Default deck file not found on this machine.'); }
      else { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end(text); }
    });
    return;
  }
  const rel = req.url === '/' ? 'index.html' : req.url.split('?')[0].replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

// ---------------------------------------------------------------------- ws

const wss = new WebSocket.Server({ server: httpServer });

function send(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function broadcast(room) {
  for (const client of wss.clients) {
    if (client.roomCode === room.code && client.seat != null) {
      send(client, { type: 'state', state: stateFor(room, client.seat) });
    }
  }
}

wss.on('connection', (ws) => {
  ws.roomCode = null;
  ws.seat = null;

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'create' || msg.type === 'join' || msg.type === 'rejoin') {
      let room;
      if (msg.type === 'create') {
        room = newRoom();
      } else {
        room = rooms.get(String(msg.code || '').toUpperCase());
        if (!room) return send(ws, { type: 'error', message: 'Room not found.' });
      }
      let player = null;
      if (msg.type === 'rejoin') {
        player = room.seats.find((p) => p && p.token === msg.token) || null;
        if (!player) return send(ws, { type: 'error', message: 'Could not rejoin (bad token).' });
      } else {
        const free = room.seats.findIndex((s) => s === null);
        if (free === -1) return send(ws, { type: 'error', message: 'Room is full (4 players).' });
        player = emptyPlayer(free, msg.name);
        room.seats[free] = player;
        roomLog(room, player.name + ' joined seat ' + (free + 1) + '.');
      }
      player.connected = true;
      ws.roomCode = room.code;
      ws.seat = player.seat;
      ws.playerToken = player.token;
      send(ws, { type: 'joined', code: room.code, seat: player.seat, token: player.token });
      broadcast(room);
      return;
    }

    const room = rooms.get(ws.roomCode || '');
    if (!room || ws.seat == null) return send(ws, { type: 'error', message: 'Join a room first.' });
    const player = room.seats[ws.seat];
    if (!player) return;

    if (msg.type === 'deck') {
      send(ws, { type: 'deck_loading' });
      try {
        const info = await loadDeck(player, msg.text || '', (done, total) => send(ws, { type: 'deck_progress', done, total }));
        roomLog(room, player.name + ' loaded a deck (' + info.total + ' cards' + (info.commander ? ', commander: ' + info.commander : '') + ').');
        send(ws, { type: 'deck_loaded', info });
      } catch (err) {
        send(ws, { type: 'error', message: 'Deck load failed: ' + err.message });
      }
      broadcast(room);
      return;
    }

    if (msg.type === 'start') {
      // Never start on an empty library: that is exactly how a game ends up
      // with zero cards in hand and a Draw button that silently does nothing.
      const noDeck = room.seats.filter(Boolean).find((p) => p.zones.library.length === 0);
      if (noDeck) return send(ws, { type: 'error', message: noDeck.name + ' has no deck loaded yet. Load a deck first, then Start game.' });
      startGame(room);
      broadcast(room);
      return;
    }

    if (msg.type === 'action') {
      applyAction(room, player, msg);
      broadcast(room);
    }
  });

  ws.on('close', () => {
    const room = rooms.get(ws.roomCode || '');
    if (room && ws.seat != null && room.seats[ws.seat]) {
      room.seats[ws.seat].connected = false;
      broadcast(room);
    }
  });
});

httpServer.listen(PORT, () => {
  console.log('Commander Table server listening on http://localhost:' + PORT);
});
