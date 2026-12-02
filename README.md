# 🎮 BINGO! - 2-Player Realtime Duel

A fast-paced, 2-player head-to-head online Bingo game built as a single deployable web app optimized for **Render's free tier**. Features a bold **Neobrutalism** visual identity, real-time multiplayer via Socket.IO, zero database dependencies, responsive mobile-first gameplay, audio effects synthesized with the Web Audio API, and haptic/screen-shake feedback.

---

## 🚀 Live Deployment to Render (Free Tier)

Deploying to Render takes under 2 minutes:

### Step-by-Step Instructions:

1. **Push this repository to GitHub or GitLab**.
2. Go to your [Render Dashboard](https://dashboard.render.com/) and click **New +** → **Web Service**.
3. Connect your repository.
4. Configure the Web Service settings:
   - **Name**: `bingo-online` (or your preferred name)
   - **Environment**: `Node`
   - **Region**: Any region closest to your players (e.g., Oregon, Frankfurt, Singapore)
   - **Branch**: `main`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: **Free**
5. (Optional) In Advanced / Environment Variables, `PORT` is automatically injected by Render (defaults to 10000 or custom port).
6. Click **Deploy Web Service**!

Render will build and deploy your app. The `/health` endpoint is provided for uptime monitoring and zero-downtime health probes.

### Free Tier Cold Start Handling:
Render spins down free-tier instances after 15 minutes of inactivity. When a player opens the homepage, the client automatically displays a playful Neobrutalist **"Waking up server... (free tier spin up)"** indicator until the WebSocket connects, and features auto-reconnect with exponential backoff.

---

## 🛠️ Tech Stack

- **Runtime & Server**: Node.js + Express
- **Real-time WebSockets**: Socket.IO
- **Frontend**: Plain HTML5, CSS3, and Vanilla JavaScript (served directly by Express from `/public` — **no build step, no webpack/vite bundling**)
- **State Store**: High-performance in-memory `Map` (no database needed)
- **Audio**: Web Audio API synthesizer (procedural tones and chords, 0 external audio asset dependencies)
- **Haptics**: `navigator.vibrate` with graceful fallback to CSS screen-shake animation
- **Typography**: Google Fonts (*Archivo Black*, *Space Grotesk*, and *Space Mono*)

---

## 🎨 UI Theme: Neobrutalism

Designed with the vibrant, bold **Neobrutalism** aesthetic:
- **Cream Background**: `#FFF8E7` with subtle geometric dot grid pattern.
- **Thick Solid Black Borders**: 3–4px high-contrast ink borders on all cards, buttons, inputs, and tiles.
- **Hard Offset Drop Shadows**: No blur (`box-shadow: 5px 5px 0 #121212`).
- **Saturated Flat Colors**:
  - Yellow: `#FFDE59` (Filled tiles & host cards)
  - Pink: `#FF6B9D` (Crossed-off numbers & struck letters)
  - Blue: `#4D96FF` (Join cards & opponent turn banner)
  - Green: `#6BCB77` (Victory banner & ready badges)
  - Orange: `#FF9F43` (Action cards & alerts)
  - Purple: `#B39DDB` (Rules & host badge)
- **Playful Tilts & Press Effects**: Tactile button presses (`translate(3px, 3px)`), tilted stickers, and confetti celebrations.
- **Mobile-First Responsive**: Minimum 52px touch targets, zero horizontal scrolling, tested on 360px viewport widths.

---

## 🎲 Game Rules & Flow

1. **Create Room**:
   - Host generates a unique 5-character room code (e.g., `K7M9X`). Confusing characters (`0/O`, `1/I`) are excluded.
   - The creator becomes the room Host.
2. **Join Room**:
   - Opponent enters the 5-character code or clicks an invite link (`?room=CODE`).
   - Max 2 players per room; instant validation prevents invalid codes or full room joins.
3. **Setup Phase (5×5 Grid Preparation)**:
   - Each player fills their empty 5×5 grid by tapping cells in sequence (1 through 25).
   - "RESET MY GRID" clears the grid to start over.
   - "QUICK FILL" instantly randomizes numbers 1–25.
   - Each player only sees their own grid; opponent status is displayed as `Filling (X/25)` or `READY`.
4. **Host Starts Game**:
   - The START button activates once both players are READY.
   - Server randomly selects who goes first.
5. **Gameplay (Taking Turns)**:
   - Only the active player can tap an uncalled number on their grid.
   - Server marks the number called and broadcasts to both players.
   - Both players' boards cross out that number with a bold black **X** on pink tiles.
   - Opponent's phone vibrates (`navigator.vibrate([200])`) or triggers a screen shake.
   - Turn alternates to the other player.
6. **Scoring (B-I-N-G-O Letters)**:
   - Server calculates completed lines (5 rows + 5 columns + 2 diagonals = 12 total lines).
   - 1 completed line strikes **B**, 2 strikes **I**, 3 strikes **N**, 4 strikes **G**, 5 strikes **O**.
   - Completed lines are highlighted with a glowing green border on the board.
   - **First player to achieve 5 lines wins!**
   - **Tie-Breaker Rule**: If both reach 5 lines on the same call, the caller who made the move wins.
7. **Game Over & Reveal**:
   - Winner is crowned with confetti.
   - Both players can inspect the opponent's final board.
   - **Rematch**: Either player can request a rematch. When both accept, players return to the setup phase in the same room.

---

## 🛡️ Server Rules & Robustness

- **Server is the Single Source of Truth**:
  - Opponent grid layouts are never sent over the wire during lobby or play.
  - Line counts, winning condition, and valid turns are strictly enforced on the server.
- **Disconnect & Reconnect Grace Period**:
  - If a player drops, their spot is reserved for 60 seconds.
  - Players reconnect seamlessly using their stored session token (`localStorage`).
  - If disconnected past 60s, the remaining player is awarded victory.
- **Inactivity Cleanup**:
  - Stale or inactive rooms are cleaned up every 5 minutes (rooms inactive > 30 minutes).

---

## 📡 API & Socket Events

### HTTP Endpoints
- `GET /` — Serves the frontend single-page application.
- `GET /health` — Returns server uptime and active room count:
  ```json
  {
    "status": "ok",
    "uptime": 124.5,
    "activeRooms": 3,
    "timestamp": "2026-11-25T11:30:00.000Z"
  }
  ```

### Socket.IO Events
- **Client to Server**:
  - `create_room`: `{ playerName, sessionId }`
  - `join_room`: `{ roomCode, playerName, sessionId }`
  - `reconnect_session`: `{ roomCode, sessionId }`
  - `update_grid`: `{ roomCode, grid, filledCount, ready }`
  - `reset_grid`: `{ roomCode }`
  - `start_game`: `{ roomCode }`
  - `call_number`: `{ roomCode, number }`
  - `request_rematch`: `{ roomCode }`
  - `leave_room`: `{ roomCode }`
- **Server to Client**:
  - `room_created`, `room_joined`, `reconnect_success`, `reconnect_failed`
  - `room_state` (sanitized room snapshot)
  - `number_called`: `{ calledNumber, callerId, callerName, nextTurnPlayerId }`
  - `game_over`: `{ winnerId, winnerName, winReason, calledNumbers }`
  - `toast_message`: `{ title, message, type }`
  - `error_message`: `{ message }`

---

## 💻 Local Development

```bash
# 1. Clone the repo
git clone https://github.com/your-username/bingo-online.git
cd bingo-online

# 2. Install dependencies
npm install

# 3. Start local development server
npm start
# or with auto-restart on changes:
npm run dev

# 4. Open in browser
http://localhost:3000

# 5. Run automated test suite
npm test
```

---

## 📄 License
MIT License. Built for fun and head-to-head competition!
