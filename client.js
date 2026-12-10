// Commander Table client: talks to the server over one WebSocket.
// The server holds the truth; this page only renders what it is sent.
// You only ever receive your own hand (the server enforces that).

const $ = (id) => document.getElementById(id);
const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);

let state = null;
let selected = null; // { zone, cardId } on my battlefield

function send(obj) { ws.send(JSON.stringify(obj)); }
function act(action, extra) { send(Object.assign({ type: 'action', action }, extra || {})); }

ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.type === 'joined') {
    localStorage.setItem('ct_room', msg.code);
    localStorage.setItem('ct_token', msg.token);
    $('roomInfo').textContent = 'Room ' + msg.code + ' · you are seat ' + (msg.seat + 1) + '. Share the code with your friends.';
  } else if (msg.type === 'error') {
    alert(msg.message);
  } else if (msg.type === 'deck_loading') {
    $('deckStatus').textContent = 'Loading deck from Scryfall (first time can take a bit)…';
    $('startBtn').disabled = true;
  } else if (msg.type === 'deck_progress') {
    $('deckStatus').textContent = 'Loading deck… ' + msg.done + ' / ' + msg.total + ' cards.';
  } else if (msg.type === 'deck_loaded') {
    $('deckStatus').textContent = 'Deck loaded: ' + msg.info.total + ' cards' + (msg.info.commander ? ', commander ' + msg.info.commander : '') + '.';
    $('startBtn').disabled = false;
  } else if (msg.type === 'state') {
    state = msg.state;
    render();
  }
};

ws.onopen = () => {
  // Try to rejoin a room after a page refresh.
  const code = localStorage.getItem('ct_room');
  const token = localStorage.getItem('ct_token');
  if (code && token) send({ type: 'rejoin', code, token });
};

// ---------------------------------------------------------------- lobby UI

$('createBtn').onclick = () => send({ type: 'create', name: $('nameInput').value.trim() });
$('joinBtn').onclick = () => send({ type: 'join', code: $('codeInput').value.trim(), name: $('nameInput').value.trim() });
$('loadDeckBtn').onclick = () => send({ type: 'deck', text: $('deckText').value });
$('startBtn').onclick = () => send({ type: 'start' });
$('preconBtn').onclick = async () => {
  $('deckStatus').textContent = 'Fetching the Counter Blitz list…';
  const res = await fetch('/api/default-deck');
  if (!res.ok) { $('deckStatus').textContent = 'Precon file not found on the server machine. Paste a decklist instead.'; return; }
  $('deckText').value = await res.text();
  send({ type: 'deck', text: $('deckText').value });
};

// ---------------------------------------------------------------- rendering

function cardEl(card, zone, clickable) {
  const div = document.createElement('div');
  div.className = 'card' + (card.tapped ? ' tapped' : '') + (selected && selected.cardId === card.id ? ' selected' : '');
  const counters = card.counters && card.counters['+1/+1'];
  div.innerHTML =
    (card.image ? '<img src="' + card.image + '" alt="">' : '<div class="noimg">' + escapeHtml(card.name) + '<br>' + escapeHtml(card.oracle_text || '') + '</div>') +
    (counters ? '<span class="counters">+' + counters + '/+' + counters + '</span>' : '') +
    '<div class="cname">' + escapeHtml(card.name) + '</div>';
  div.title = card.name + (card.oracle_text ? '\n' + card.oracle_text : '');
  if (clickable) div.onclick = () => { selected = { zone, cardId: card.id }; render(); };
  return div;
}

function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function me() { return state.players[state.you]; }

function render() {
  if (!state) return;
  const mine = me();
  $('table').classList.toggle('hidden', !state.started && !mine);
  if (!mine) return;

  // Opponents (everyone else, in seat order).
  const opps = $('opponents');
  opps.innerHTML = '';
  state.players.forEach((p) => {
    if (!p || p.seat === state.you) return;
    const d = document.createElement('div');
    d.className = 'opp' + (state.turnSeat === p.seat ? ' active' : '');
    const cmdFrom = mine.commanderDamageFrom[p.seat] || 0;
    d.innerHTML =
      '<div class="who"><span>' + escapeHtml(p.name) + (p.connected ? '' : ' (away)') + '</span><span class="life">' + p.life + '</span></div>' +
      '<div class="hint">Hand: ' + p.handCount + ' · Library: ' + p.libraryCount + ' · Poison: ' + p.poison +
      ' · Cmd dmg to you: ' + cmdFrom + '/21</div>' +
      '<div class="row statBtns"><span class="hint">Commander damage to me:</span>' +
      '<button data-cmd="' + p.seat + '" data-amt="1">+1</button><button data-cmd="' + p.seat + '" data-amt="5">+5</button></div>';
    const bf = document.createElement('div');
    bf.className = 'cardRow';
    if (p.command) { const c = cardEl(p.command, 'command', false); c.classList.add('commanderCard'); bf.appendChild(c); }
    p.battlefield.forEach((c) => bf.appendChild(cardEl(c, 'battlefield', false)));
    d.appendChild(bf);
    opps.appendChild(d);
  });
  opps.querySelectorAll('button[data-cmd]').forEach((b) => {
    b.onclick = () => act('commander_damage', { fromSeat: Number(b.dataset.cmd), amount: Number(b.dataset.amt) });
  });

  // Turn bar + log.
  const active = state.players[state.turnSeat];
  $('turnInfo').textContent = state.started
    ? (active ? active.name + "'s turn" : '') + ' · Phase: ' + state.phase + (state.turnSeat === state.you ? ' (your turn)' : '')
    : 'Lobby: load decks, then Start game.';
  $('log').innerHTML = state.log.map(escapeHtml).join('<br>');

  // My status panel.
  $('myStatus').innerHTML =
    '<b>' + escapeHtml(mine.name) + '</b> · Life <span class="life">' + mine.life + '</span> ' +
    '<span class="statBtns"><button id="lifeMinus">−1</button><button id="lifePlus">+1</button></span>' +
    ' · Poison ' + mine.poison + ' <span class="statBtns"><button id="poiPlus">+1</button><button id="poiMinus">−1</button></span>' +
    ' · Library ' + mine.libraryCount + ' <button id="drawBtn">Draw</button> <button id="shuffleBtn">Shuffle</button>' +
    (mine.command ? ' · Commander casts: ' + mine.commanderCasts + ' (tax +' + mine.commanderCasts * 2 + ')' : '');
  $('lifeMinus').onclick = () => act('life', { delta: -1 });
  $('lifePlus').onclick = () => act('life', { delta: 1 });
  $('poiPlus').onclick = () => act('poison', { delta: 1 });
  $('poiMinus').onclick = () => act('poison', { delta: -1 });
  $('drawBtn').onclick = () => act('draw', { count: 1 });
  $('shuffleBtn').onclick = () => act('shuffle', {});

  // My command zone + battlefield.
  const bf = $('myBattlefield');
  bf.innerHTML = '';
  if (mine.command) {
    const c = cardEl(mine.command, 'command', true);
    c.classList.add('commanderCard');
    bf.appendChild(c);
  }
  mine.battlefield.forEach((c) => bf.appendChild(cardEl(c, 'battlefield', true)));

  // Action bar for the selected card.
  const bar = $('actionBar');
  const selCard = selected ? findMyCard(selected) : null;
  bar.classList.toggle('hidden', !selCard);
  if (selCard) $('selectedName').textContent = selCard.name;

  // My hand: click a card to play it to the battlefield.
  const hand = $('myHand');
  hand.innerHTML = '';
  (mine.hand || []).forEach((c) => {
    const el = cardEl(c, 'hand', false);
    el.onclick = () => { if (confirm('Play ' + c.name + ' to the battlefield?')) act('move', { cardId: c.id, from: 'hand', to: 'battlefield' }); };
    hand.appendChild(el);
  });

  // My graveyard + exile piles.
  const piles = $('myPiles');
  piles.innerHTML = '';
  mine.graveyard.forEach((c) => {
    const el = cardEl(c, 'graveyard', false);
    el.onclick = () => { if (confirm('Return ' + c.name + ' to your hand?')) act('move', { cardId: c.id, from: 'graveyard', to: 'hand' }); };
    piles.appendChild(el);
  });
  mine.exile.forEach((c) => piles.appendChild(cardEl(c, 'exile', false)));
}

function findMyCard(sel) {
  const mine = me();
  if (!mine) return null;
  if (sel.zone === 'command') return mine.command && mine.command.id === sel.cardId ? mine.command : null;
  return (mine[sel.zone] || []).find((c) => c.id === sel.cardId) || null;
}

document.querySelectorAll('#actionBar button').forEach((b) => {
  b.onclick = () => {
    if (!selected) return;
    const a = b.dataset.act;
    if (a === 'tap') act('tap', { cardId: selected.cardId });
    else if (a === 'counterPlus') act('counter', { cardId: selected.cardId, delta: 1 });
    else if (a === 'counterMinus') act('counter', { cardId: selected.cardId, delta: -1 });
    else if (a === 'toHand') act('move', { cardId: selected.cardId, from: selected.zone, to: 'hand' });
    else if (a === 'toGraveyard') act('move', { cardId: selected.cardId, from: selected.zone, to: 'graveyard' });
    else if (a === 'toExile') act('move', { cardId: selected.cardId, from: selected.zone, to: 'exile' });
    else if (a === 'toCommand') act('move', { cardId: selected.cardId, from: selected.zone, to: 'command' });
    if (a.startsWith('to')) selected = null;
  };
});

document.querySelectorAll('#centerBar button[data-phase]').forEach((b) => {
  b.onclick = () => act('phase', { phase: b.dataset.phase });
});
$('endTurnBtn').onclick = () => act('end_turn', {});
