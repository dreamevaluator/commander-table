# Commander Table (v1 scaffold)

A shared online Commander table for up to 4 players, built as a plain Node.js
server plus a browser client. This is a **starting codebase, not a finished
game**. It implements the table itself (rooms, hidden hands, zones, life,
commander damage, poison, turns) so Fred and his friends can sit down at the
same virtual table. It does **not** enforce Magic's rules beyond those core
mechanics; see "Not built yet" below, in plain terms.

## Install and run

You need Node.js 18 or newer (for the built-in `fetch`).

```sh
cd ~/workspace/commander-game/app
npm install
node server.js
```

Then open `http://localhost:3000` in a browser. The port can be changed with
the `PORT` environment variable, e.g. `PORT=8080 node server.js`.

## How a game works

1. One player presses **Create room** and gets a 6-character room code.
2. Up to 3 friends open the same page (same server address), enter the code,
   and press **Join room**.
3. Each player loads a deck:
   - **Load Counter Blitz precon** fetches the Tidus precon list that lives at
     `~/workspace/mtg-art-upgrades/decklist-counter-blitz.txt` on the server
     machine and loads it, or
   - paste any decklist as text (one card per line, `1 Card Name` or just
     `Card Name`). Mark the commander with a `# Commander: Card Name` line or
     by ending its line with `*CMDR*`. The commander starts in the command
     zone; the rest of the deck is shuffled into the library.
4. Anyone presses **Start game**: libraries shuffle, everyone draws 7, life
   starts at 40.
5. During the game: click a hand card to play it to the battlefield, click a
   battlefield card to select it and tap/untap it, add or remove +1/+1
   counters, or move it to hand, graveyard, exile, or the command zone.
   Life and poison buttons are in your status bar. Commander damage is
   tracked per opponent with the +1/+5 buttons on their panel (it also
   lowers your life). **End turn** passes the turn and untaps the next
   player's battlefield.

Card names, mana costs, type lines, oracle text, and images come from the
[Scryfall API](https://scryfall.com/docs/api) and are cached in
`cards-cache.json` next to `server.js`, so a deck only needs the network the
first time it is loaded. If Scryfall is unreachable, cards load as text
placeholders and the game still works.

## What works

- Rooms with join codes, up to 4 seats, reconnect by token after a refresh.
- The server is the source of truth. **Hidden hands are real**: a player only
  ever receives their own hand; everyone else's hand and library are counts.
- Zones per player: library, hand, battlefield, graveyard, exile, command
  zone (with a commander-cast count for commander tax).
- Life totals (start at 40), poison counters, and a commander damage matrix
  (damage tracked per attacking commander, shown against the 21 limit).
- Turn and phase marker; ending your turn untaps the next player's
  battlefield, like the real untap step.
- Deck loading from pasted text or the Counter Blitz precon file; Scryfall
  card data with a local cache.

## Not built yet (honest list)

- **No card-specific effects.** Sol Ring does not add mana, Tidus does not
  move counters, nothing triggers. Every card is a picture with a name until
  its effect is programmed in, deck by deck. This is the big one.
- **No full rules enforcement.** The game does not check mana costs, color
  identity, timing, the stack, priority, targeting, or whether a play is
  legal. It will not stop an illegal play. Players still referee each other,
  like on a manual table (Untap, Playgroup), just with the bookkeeping done.
- No combat automation (no attacker/blocker flow, no automatic damage).
- No mulligan flow, no tokens, no copies, no counters other than +1/+1.
- No accounts, no saving a game between sessions, no built-in voice chat
  (use Discord alongside, as planned).
- The server trusts clients about their own cards and totals (fine for a
  friend group, not cheat-proof against a determined player).

## Files

- `server.js` — http server, WebSocket rooms, game state, and actions.
- `scryfall.js` — Scryfall lookups with a polite rate limit and JSON cache.
- `public/` — the browser client (`index.html`, `style.css`, `client.js`).
- `cards-cache.json` — generated cache of card data (safe to delete; it
  refills from Scryfall on the next deck load).
