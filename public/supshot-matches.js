/* SupShot Match Center
   Adds scorer-to-profile submission, verification inbox, match history and public player lookup.
   Existing scoring engines remain untouched. */
(() => {
  "use strict";

  const API = () => window.SupShotProfiles;
  const $ = id => document.getElementById(id);
  const identity = () => {
    try { return JSON.parse(localStorage.getItem("supshot_identity_v1") || "null"); }
    catch (_) { return null; }
  };
  const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
  const statusLabel = status => ({
    draft: "Draft", pending_verification: "Awaiting verification", verified: "Verified",
    disputed: "Disputed / not approved", provisional: "Provisional"
  }[status] || status || "Unknown");

  let players = [];
  let rows = [];
  let currentSport = "cricket";
  let busy = false;

  const statFields = {
    cricket: ["runs", "balls", "fours", "sixes", "wickets", "catches", "runOuts", "overs", "maidens"],
    football: ["goals", "assists", "shots", "yellowCards", "redCards", "minutes", "saves"],
    basketball: ["points", "rebounds", "assists", "steals", "blocks", "fouls"],
    badminton: ["points", "gamesWon"],
    table_tennis: ["points", "gamesWon"]
  };

  function injectStyles() {
    if ($("ssMatchCenterStyles")) return;
    const style = document.createElement("style");
    style.id = "ssMatchCenterStyles";
    style.textContent = `
      .ssmc-modal{position:fixed;inset:0;z-index:10060;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:14px;overflow:auto}
      .ssmc-modal[hidden]{display:none!important}.ssmc-box{width:min(900px,100%);max-height:92vh;overflow:auto;background:var(--panel,#101b2b);color:var(--text,#f5f7fb);border:1px solid var(--line,#34465c);border-radius:18px;padding:18px;box-shadow:0 24px 70px #0009}
      .ssmc-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}.ssmc-head h2{margin:0;font-size:21px}.ssmc-close{border:0;background:transparent;color:inherit;font-size:28px;cursor:pointer}
      .ssmc-tabs{display:flex;gap:7px;flex-wrap:wrap;margin-bottom:14px}.ssmc-tabs button,.ssmc-btn{border:1px solid var(--line,#34465c);border-radius:10px;padding:9px 12px;background:var(--card,#182638);color:inherit;font-weight:750;cursor:pointer}.ssmc-tabs button.active,.ssmc-btn.primary{background:#16a36a;color:#04170e;border-color:#16a36a}.ssmc-btn.danger{border-color:#a64c58;color:#ff9da7}.ssmc-btn:disabled{opacity:.5;cursor:not-allowed}
      .ssmc-panel{display:none}.ssmc-panel.active{display:block}.ssmc-muted{opacity:.72;font-size:13px}.ssmc-card{border:1px solid var(--line,#34465c);border-radius:12px;padding:12px;margin:9px 0;background:rgba(120,140,160,.06)}
      .ssmc-cardtop{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}.ssmc-card h3{margin:0 0 5px;font-size:16px}.ssmc-actions{display:flex;gap:7px;flex-wrap:wrap;margin-top:10px}.ssmc-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}.ssmc-field{display:grid;gap:5px;margin:8px 0}.ssmc-field label{font-size:12px;opacity:.8}.ssmc-field input,.ssmc-field select{width:100%;min-width:0;padding:10px;border:1px solid var(--line,#34465c);border-radius:9px;background:var(--bg,#0b1522);color:inherit}
      .ssmc-player{border:1px solid var(--line,#34465c);border-radius:11px;padding:10px;margin:9px 0}.ssmc-playergrid{display:grid;grid-template-columns:1.2fr .8fr 1fr;gap:8px}.ssmc-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin-top:8px}.ssmc-stats input{width:100%;min-width:0;padding:8px;border:1px solid var(--line,#34465c);border-radius:8px;background:var(--bg,#0b1522);color:inherit}.ssmc-note{padding:10px;border-radius:9px;background:rgba(100,130,160,.12);margin:8px 0;font-size:13px}.ssmc-error{color:#ff929d;min-height:18px;font-size:13px}.ssmc-good{color:#64dba5}.ssmc-statline{display:flex;gap:8px;flex-wrap:wrap;font-size:13px;margin-top:8px}.ssmc-badge{font-size:11px;padding:4px 7px;border-radius:99px;background:rgba(130,150,170,.18)}
      @media(max-width:640px){.ssmc-box{padding:13px}.ssmc-row{grid-template-columns:1fr}.ssmc-playergrid{grid-template-columns:1fr}.ssmc-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.ssmc-head h2{font-size:18px}}
    `;
    document.head.appendChild(style);
  }

  function injectModal() {
    if ($("ssMatchCenterModal")) return;
    const modal = document.createElement("div");
    modal.id = "ssMatchCenterModal";
    modal.className = "ssmc-modal";
    modal.hidden = true;
    modal.innerHTML = `
      <div class="ssmc-box" role="dialog" aria-modal="true" aria-labelledby="ssmcTitle">
        <div class="ssmc-head"><h2 id="ssmcTitle">🏆 SupShot Match Center</h2><button class="ssmc-close" type="button" data-ssmc-close aria-label="Close">×</button></div>
        <div id="ssmcNotice" class="ssmc-note" hidden role="status"></div>
        <div class="ssmc-tabs">
          <button type="button" class="active" data-ssmc-tab="inbox">Approvals</button>
          <button type="button" data-ssmc-tab="history">My Matches</button>
          <button type="button" data-ssmc-tab="lookup">Find Player</button>
        </div>
        <section class="ssmc-panel active" data-ssmc-panel="inbox"><p class="ssmc-muted">Matches waiting for your captain or player-stat confirmation.</p><div id="ssmcInbox">Loading…</div></section>
        <section class="ssmc-panel" data-ssmc-panel="history"><div class="ssmc-actions"><button class="ssmc-btn" type="button" id="ssmcRefreshHistory">Refresh</button></div><div id="ssmcHistory">Loading…</div></section>
        <section class="ssmc-panel" data-ssmc-panel="lookup">
          <div class="ssmc-row"><div class="ssmc-field"><label for="ssmcPlayerId">Public Player ID</label><input id="ssmcPlayerId" placeholder="e.g. DEVESH_01" maxlength="20"></div><div class="ssmc-field" style="align-self:end"><button class="ssmc-btn primary" type="button" id="ssmcLookupButton">Find Player</button></div></div>
          <div id="ssmcPlayerResult"></div>
          <div class="ssmc-card"><h3>Claim a Guest Player Profile</h3><p class="ssmc-muted">Enter the claim code shared with you by the person who created your guest player profile.</p><div class="ssmc-row"><div class="ssmc-field"><label for="ssmcClaimCode">Claim code</label><input id="ssmcClaimCode" maxlength="24" placeholder="Enter claim code"></div><div class="ssmc-field" style="align-self:end"><button class="ssmc-btn primary" type="button" id="ssmcClaimButton">Claim Profile</button></div></div><div id="ssmcClaimResult" class="ssmc-muted" role="status"></div></div>
        </section>
      </div>`;
    document.body.appendChild(modal);

    const save = document.createElement("div");
    save.id = "ssSaveMatchModal";
    save.className = "ssmc-modal";
    save.hidden = true;
    save.innerHTML = `
      <div class="ssmc-box" role="dialog" aria-modal="true" aria-labelledby="ssSaveMatchTitle">
        <div class="ssmc-head"><h2 id="ssSaveMatchTitle">Save Match to SupShot</h2><button class="ssmc-close" type="button" data-sssave-close aria-label="Close">×</button></div>
        <p class="ssmc-muted">Match results are saved to player profiles. Account-owned players must confirm their own stats, and the opposing captain confirms the final result.</p>
        <div class="ssmc-row">
          <div class="ssmc-field"><label for="ssSaveMatchTitleInput">Match title</label><input id="ssSaveMatchTitleInput" maxlength="80"></div>
          <div class="ssmc-field"><label for="ssSaveVerifierId">Opposing captain's Player ID (optional)</label><input id="ssSaveVerifierId" maxlength="20" placeholder="Needed for captain verification"></div>
        </div>
        <div class="ssmc-note">If no opposing captain Player ID is provided, the match is saved as <b>Provisional</b> and does not count toward verified career totals.</div>
        <div id="ssSaveParticipants"></div>
        <div class="ssmc-actions"><button class="ssmc-btn" type="button" id="ssSaveAddPlayer">＋ Add Player</button><button class="ssmc-btn primary" type="button" id="ssSaveSubmit">Save & Submit Match</button><button class="ssmc-btn" type="button" data-sssave-close>Cancel</button></div>
        <div id="ssSaveError" class="ssmc-error" role="status"></div><div id="ssSaveResult"></div>
      </div>`;
    document.body.appendChild(save);

    modal.addEventListener("click", event => {
      if (event.target === modal || event.target.closest("[data-ssmc-close]")) closeMatchCenter();
      const tab = event.target.closest("[data-ssmc-tab]");
      if (tab) switchTab(tab.dataset.ssmcTab);
    });
    save.addEventListener("click", event => {
      if (event.target === save || event.target.closest("[data-sssave-close]")) closeSaveMatch();
    });
    $("ssmcRefreshHistory").addEventListener("click", loadHistory);
    $("ssmcLookupButton").addEventListener("click", lookupPlayer);
    $("ssmcClaimButton").addEventListener("click", claimPlayer);
    $("ssSaveAddPlayer").addEventListener("click", () => addParticipantRow());
    $("ssSaveSubmit").addEventListener("click", submitCurrentMatch);
  }

  function switchTab(tab) {
    document.querySelectorAll("[data-ssmc-tab]").forEach(button => button.classList.toggle("active", button.dataset.ssmcTab === tab));
    document.querySelectorAll("[data-ssmc-panel]").forEach(panel => panel.classList.toggle("active", panel.dataset.ssmcPanel === tab));
    if (tab === "inbox") loadInbox();
    if (tab === "history") loadHistory();
  }

  function notice(message, good = false) {
    const host = $("ssmcNotice");
    if (!host) { if (typeof toast === "function") toast(message); return; }
    host.hidden = !message;
    host.textContent = message || "";
    host.classList.toggle("ssmc-good", Boolean(good));
  }

  async function openMatchCenter() {
    if (identity()?.mode !== "account") {
      if (typeof toast === "function") toast("Sign in to use Match Center. Guest mode is for playing only.");
      return;
    }
    if (!API()) { if (typeof toast === "function") toast("SupShot account service is still loading."); return; }
    $("ssMatchCenterModal").hidden = false;
    notice("");
    switchTab("inbox");
  }
  function closeMatchCenter() { $("ssMatchCenterModal").hidden = true; }
  function closeSaveMatch() { $("ssSaveMatchModal").hidden = true; }

  function insertProfileButton() {
    const section = $("ssAccountPlayerSection");
    if (!section || $("ssOpenMatchCenter")) return;
    const button = document.createElement("button");
    button.id = "ssOpenMatchCenter";
    button.type = "button";
    button.className = "btn";
    button.style.marginTop = "12px";
    button.textContent = "🏆 Match Center · Approvals & Stats";
    button.addEventListener("click", openMatchCenter);
    section.appendChild(button);
  }

  function addScorerButtons() {
    const sections = [
      ["scorerApp", "cricket", "🏏 Save Cricket Match"],
      ["footballScorer", "football", "⚽ Save Football Match"],
      ["basketballScorer", "basketball", "🏀 Save Basketball Match"],
      ["badmintonScorer", "badminton", "🏸 Save Badminton Match"],
      ["tableTennisScorer", "table_tennis", "🏓 Save Table Tennis Match"]
    ];
    for (const [id, sport, label] of sections) {
      const section = $(id);
      if (!section || $("ssSaveButton_" + sport)) continue;
      const button = document.createElement("button");
      button.id = "ssSaveButton_" + sport;
      button.type = "button";
      button.className = "btn";
      button.textContent = label;
      button.style.margin = "10px 0";
      button.addEventListener("click", () => openSaveMatch(sport));
      const anchor = section.querySelector(".topbar,.sportTop") || section.firstElementChild;
      if (anchor) anchor.insertAdjacentElement("afterend", button);
      else section.prepend(button);
    }
  }

  async function loadAccountPlayers() {
    const me = await API().me();
    players = (me.players || me.profiles || []).map(p => ({
      id: p.id,
      publicId: p.public_id || p.publicId,
      name: p.display_name || p.displayName || p.name || "Player"
    }));
    return players;
  }

  function normalizeSportName(sport) {
    return sport === "table_tennis" ? "table tennis" : sport;
  }

  function readCricketParticipants() {
    if (typeof state === "undefined" || !state.ended || typeof calcStats !== "function" || typeof getRoster !== "function") return [];
    const stats = calcStats();
    const rows = [];
    for (const [teamNo, teamName] of [[1, state.team1 || "Team A"], [2, state.team2 || "Team B"]]) {
      const roster = getRoster(teamNo);
      for (const name of roster) {
        const batting = stats.bat[name] || {};
        const bowling = stats.bowl[name] || {};
        rows.push({
          name,
          team: teamName,
          stats: {
            runs: Number(batting.runs || 0), balls: Number(batting.balls || 0),
            fours: Number(batting.fours || 0), sixes: Number(batting.sixes || 0),
            wickets: Number(bowling.wickets || 0),
            overs: Number(((bowling.balls || 0) / 6).toFixed(2)),
            catches: 0, runOuts: 0, maidens: 0
          }
        });
      }
    }
    return rows;
  }

  function readRacketParticipants(sport) {
    const game = sport === "badminton" ? (typeof bd !== "undefined" ? bd : null) : (typeof tt !== "undefined" ? tt : null);
    if (!game) return [];
    const prefix = sport === "badminton" ? "bd" : "tt";
    const a = $(prefix + "NameA")?.textContent || $(prefix + "InA")?.value || "Player 1";
    const b = $(prefix + "NameB")?.textContent || $(prefix + "InB")?.value || "Player 2";
    return [
      { name: a, team: a, stats: { points: Number(game.a || 0), gamesWon: Number(game.ga || 0) } },
      { name: b, team: b, stats: { points: Number(game.b || 0), gamesWon: Number(game.gb || 0) } }
    ];
  }

  function readCurrentResult(sport) {
    if (sport === "cricket" && typeof state !== "undefined") {
      return {
        sport, team1: state.team1, team2: state.team2, firstBattingTeam: state.firstBattingTeam,
        innings: state.innings, firstInningsRuns: state.firstScore, currentRuns: state.runs,
        wickets: state.wickets, overs: state.overs, target: state.target,
        result: state.result, completed: Boolean(state.ended)
      };
    }
    if (sport === "football" && typeof fb !== "undefined") {
      return { sport, team1: $("fbTeamA")?.textContent || "Home", team2: $("fbTeamB")?.textContent || "Away", scoreA: fb.a, scoreB: fb.b, shotsA: fb.shotsA, shotsB: fb.shotsB, seconds: fb.sec, period: fb.period, events: fb.events, completed: fb.sec >= Math.max(1, Number($("fbDuration")?.value || 90) * 60) };
    }
    if (sport === "basketball" && typeof bb !== "undefined") {
      return { sport, team1: $("bbNameA")?.textContent || "Home", team2: $("bbNameB")?.textContent || "Away", scoreA: bb.a, scoreB: bb.b, period: bb.q, periods: bb.qa, foulsA: bb.fa, foulsB: bb.fb, completed: typeof bbIsFinal === "function" && bbIsFinal() };
    }
    if (sport === "badminton" && typeof bd !== "undefined") {
      return { sport, player1: $("bdNameA")?.textContent, player2: $("bdNameB")?.textContent, pointsA: bd.a, pointsB: bd.b, gamesA: bd.ga, gamesB: bd.gb, completed: bd.ga >= Math.ceil(bd.best / 2) || bd.gb >= Math.ceil(bd.best / 2) };
    }
    if (sport === "table_tennis" && typeof tt !== "undefined") {
      return { sport, player1: $("ttNameA")?.textContent, player2: $("ttNameB")?.textContent, pointsA: tt.a, pointsB: tt.b, gamesA: tt.ga, gamesB: tt.gb, completed: tt.ga >= Math.ceil(tt.best / 2) || tt.gb >= Math.ceil(tt.best / 2) };
    }
    return { sport };
  }

  function openSaveMatch(sport) {
    if (identity()?.mode !== "account") {
      if (typeof toast === "function") toast("Guest mode is for playing only. Sign in to save match records.");
      return;
    }
    currentSport = sport;
    $("ssSaveError").textContent = "";
    $("ssSaveResult").innerHTML = "";
    $("ssSaveSubmit").textContent = "Save & Submit Match";
    $("ssSaveVerifierId").value = "";
    const result = readCurrentResult(sport);
    const defaultTitle = sport === "cricket" ? `${result.team1} vs ${result.team2}` :
      sport === "badminton" || sport === "table_tennis" ? `${result.player1} vs ${result.player2}` :
      `${result.team1 || "Team A"} vs ${result.team2 || "Team B"}`;
    $("ssSaveMatchTitleInput").value = defaultTitle || "Friendly match";
    if (sport === "cricket") rows = readCricketParticipants();
    else if (sport === "badminton" || sport === "table_tennis") rows = readRacketParticipants(sport);
    else {
      const teamA = result.team1 || "Team A", teamB = result.team2 || "Team B";
      rows = [
        { name: teamA + " Player 1", team: teamA, stats: {} },
        { name: teamB + " Player 1", team: teamB, stats: {} }
      ];
    }
    renderParticipantRows();
    $("ssSaveMatchModal").hidden = false;
  }

  function renderParticipantRows() {
    const host = $("ssSaveParticipants");
    host.innerHTML = `<h3 style="margin:12px 0 4px">Players & individual stats</h3><p class="ssmc-muted">Choose an existing player profile or leave it on “Create guest profile”. For football and basketball, enter each player's stats below; the scorer currently records team totals.</p>`;
    const fields = statFields[currentSport] || [];
    rows.forEach((row, index) => {
      const profileOptions = players.map(p => `<option value="${esc(p.id)}" ${row.playerId === p.id ? "selected" : ""}>${esc(p.name)} · ${esc(p.publicId)}</option>`).join("");
      const statInputs = fields.map(field => `<label class="ssmc-field"><span>${esc(field)}</span><input type="number" min="0" step="any" data-stat="${esc(field)}" value="${Number(row.stats?.[field] || 0)}"></label>`).join("");
      const card = document.createElement("div");
      card.className = "ssmc-player";
      card.innerHTML = `
        <div class="ssmc-playergrid">
          <div class="ssmc-field"><label>Player name</label><input data-row-name value="${esc(row.name)}" maxlength="40" placeholder="Player name"></div>
          <div class="ssmc-field"><label>Team</label><input data-row-team value="${esc(row.team)}" maxlength="40" placeholder="Team name"></div>
          <div class="ssmc-field"><label>Player profile</label><select data-row-profile><option value="">＋ Create guest profile</option>${profileOptions}</select></div>
        </div>
        <details><summary>Individual statistics</summary><div class="ssmc-stats">${statInputs}</div></details>
        <div class="ssmc-actions"><button type="button" class="ssmc-btn danger" data-remove-row>Remove player</button></div>`;
      card.querySelector("[data-row-name]").addEventListener("input", e => { rows[index].name = e.target.value; });
      card.querySelector("[data-row-team]").addEventListener("input", e => { rows[index].team = e.target.value; });
      card.querySelector("[data-row-profile]").addEventListener("change", e => { rows[index].playerId = e.target.value || null; });
      card.querySelectorAll("[data-stat]").forEach(input => input.addEventListener("input", e => { rows[index].stats[e.target.dataset.stat] = Number(e.target.value || 0); }));
      card.querySelector("[data-remove-row]").addEventListener("click", () => { rows.splice(index, 1); renderParticipantRows(); });
      host.appendChild(card);
    });
  }

  function addParticipantRow() {
    const result = readCurrentResult(currentSport);
    const defaultTeam = rows.length % 2 === 0 ? (result.team1 || "Team A") : (result.team2 || "Team B");
    rows.push({ name: "", team: defaultTeam, stats: {} });
    renderParticipantRows();
  }

  async function submitCurrentMatch() {
    if (busy) return;
    if (identity()?.mode !== "account") { $("ssSaveError").textContent = "Sign in to save match records."; return; }
    const api = API();
    if (!api) { $("ssSaveError").textContent = "Account service is not ready."; return; }
    const result = readCurrentResult(currentSport);
    if (currentSport === "cricket" && !result.completed) { $("ssSaveError").textContent = "Finish the cricket match before saving it."; return; }
    if (currentSport === "football" && !result.completed) { $("ssSaveError").textContent = "Finish the match timer before saving the result."; return; }
    if (currentSport === "basketball" && !result.completed) { $("ssSaveError").textContent = "Finish all periods (and overtime if needed) before saving the result."; return; }
    if ((currentSport === "badminton" || currentSport === "table_tennis") && !result.completed) { $("ssSaveError").textContent = "Finish the match before saving it."; return; }
    if (rows.length < 2 || rows.length > 60) { $("ssSaveError").textContent = "A match needs 2–60 players."; return; }
    const names = rows.map(r => String(r.name || "").trim());
    if (names.some(n => n.length < 2 || n.length > 40)) { $("ssSaveError").textContent = "Every player needs a name of 2–40 characters."; return; }
    if (rows.some(r => !String(r.team || "").trim())) { $("ssSaveError").textContent = "Every player needs a team."; return; }

    busy = true;
    const button = $("ssSaveSubmit");
    button.disabled = true;
    button.textContent = "Saving match…";
    $("ssSaveError").textContent = "";
    const claimCodes = [];
    try {
      await loadAccountPlayers();
      const telemetrySessionId = currentSport === "cricket"
        ? await window.ssGetCricketTelemetrySession()
        : null;
      const participants = [];
      const usedIds = new Set();
      for (const row of rows) {
        let playerId = row.playerId;
        if (!playerId) {
          const guest = await api.createGuestPlayer(String(row.name).trim());
          playerId = guest.player.id;
          claimCodes.push({ name: row.name, publicId: guest.player.publicId, claimCode: guest.claimCode });
        }
        if (usedIds.has(playerId)) throw new Error("The same player profile is selected more than once. Choose a different profile for each player.");
        usedIds.add(playerId);
        const stats = {};
        for (const field of statFields[currentSport]) {
          const value = Number(row.stats?.[field] || 0);
          if (!Number.isFinite(value) || value < 0 || value > 1000000) throw new Error(`Invalid ${field} value for ${row.name}`);
          stats[field] = value;
        }
        participants.push({ playerId, teamKey: String(row.team).trim(), stats });
      }

      const verifierPlayerPublicId = $("ssSaveVerifierId").value.trim();
      const title = $("ssSaveMatchTitleInput").value.trim() || "Friendly match";
      const created = await api.createMatch({
        sport: currentSport,
        title,
        verifierPlayerPublicId,
        participants
      });
      const code = created.match.code;
      const submitted = await api.submitMatch(code, result, false, telemetrySessionId);
      const stateLabel = statusLabel(submitted.status);
      let claimHtml = "";
      if (claimCodes.length) {
        claimHtml = `<div class="ssmc-note"><b>Guest player claim codes</b><br>${claimCodes.map(c => `${esc(c.name)} (${esc(c.publicId)}): <b>${esc(c.claimCode)}</b>`).join("<br>")}<br><span class="ssmc-muted">Share each code only with the matching player. Codes expire after 30 days.</span></div>`;
      }
      const resultMessage = submitted.accepted === false
        ? `<br><b>${esc(submitted.reason || "Match was not accepted for statistics.")}</b>`
        : "";
      const resultClass = submitted.status === "disputed" ? "ssmc-note" : "ssmc-note ssmc-good";
      $("ssSaveResult").innerHTML = `<div class="${resultClass}"><b>${submitted.accepted === false ? "Match rejected by automatic check" : "Match saved!"}</b><br>Match code: <b>${esc(code)}</b><br>Status: <b>${esc(stateLabel)}</b>${resultMessage}<br>Share the match code with the opposing captain if they need to verify it.${claimHtml}</div>`;
      button.textContent = "Saved";
      await loadInbox();
    } catch (error) {
      $("ssSaveError").textContent = error.message || "Could not save this match.";
      button.textContent = "Save & Submit Match";
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  async function loadInbox() {
    const host = $("ssmcInbox");
    if (!host) return;
    host.textContent = "Loading…";
    try {
      const data = await API().getMatchInbox();
      const matches = data.matches || [];
      if (!matches.length) { host.innerHTML = `<p class="ssmc-muted">No matches are waiting for your verification.</p>`; return; }
      host.innerHTML = "";
      for (const match of matches) {
        const card = document.createElement("div");
        card.className = "ssmc-card";
        const mine = match.participants.filter(p => p.isMine && !p.playerDecision);
        const participantLines = match.participants.map(p => `<div class="ssmc-statline"><b>${esc(p.displayName)}</b> · ${esc(p.team)} · ${p.isMine ? "Your player" : "Player"} · ${esc(p.playerDecision || "Awaiting player check")}</div>`).join("");
        card.innerHTML = `<div class="ssmc-cardtop"><div><h3>${esc(match.title)}</h3><div class="ssmc-muted">${esc(match.code)} · ${esc(match.sport)} · ${esc(statusLabel(match.status))}</div></div><span class="ssmc-badge">${match.canVerifyResult ? "Captain check" : "Player check"}</span></div>${participantLines}<div class="ssmc-actions" data-actions></div>`;
        const actions = card.querySelector("[data-actions]");
        if (match.canVerifyResult && !match.resultDecision) {
          const confirm = document.createElement("button"); confirm.className = "ssmc-btn primary"; confirm.textContent = "Confirm match result";
          confirm.addEventListener("click", () => decideCaptain(match.code, "confirm"));
          const dispute = document.createElement("button"); dispute.className = "ssmc-btn danger"; dispute.textContent = "Dispute result";
          dispute.addEventListener("click", () => decideCaptain(match.code, "dispute"));
          actions.append(confirm, dispute);
        }
        for (const player of mine) {
          const confirm = document.createElement("button"); confirm.className = "ssmc-btn primary"; confirm.textContent = `Confirm ${player.displayName}'s stats`;
          confirm.addEventListener("click", () => decidePlayer(match.code, player.playerId, "confirm"));
          const dispute = document.createElement("button"); dispute.className = "ssmc-btn danger"; dispute.textContent = `Dispute ${player.displayName}'s stats`;
          dispute.addEventListener("click", () => decidePlayer(match.code, player.playerId, "dispute"));
          actions.append(confirm, dispute);
        }
        host.appendChild(card);
      }
    } catch (error) {
      host.textContent = error.message || "Could not load verification inbox.";
    }
  }

  async function decideCaptain(code, decision) {
    try {
      const result = await API().verifyMatch(code, decision, "");
      notice(result.status === "verified" ? "Match verified. Eligible statistics can now count toward career totals." : result.status === "pending_verification" ? "Result confirmed. Waiting for player-stat confirmations." : "Match disputed. It will not count toward verified career totals.", result.status === "verified");
      await loadInbox(); await loadHistory();
    } catch (error) { notice(error.message || "Could not submit verification."); }
  }

  async function decidePlayer(code, playerId, decision) {
    try {
      const result = await API().verifyPlayerStats(code, playerId, decision, "");
      notice(result.status === "verified" ? "All required checks are complete. Match verified!" : result.status === "disputed" ? "Match disputed. It will not count toward verified career totals." : "Your stats confirmation was saved. The match is waiting for the remaining checks.", result.status === "verified");
      await loadInbox(); await loadHistory();
    } catch (error) { notice(error.message || "Could not submit player verification."); }
  }

  async function loadHistory() {
    const host = $("ssmcHistory");
    if (!host) return;
    host.textContent = "Loading…";
    try {
      const data = await API().getMyMatches();
      const matches = data.matches || [];
      if (!matches.length) { host.innerHTML = `<p class="ssmc-muted">No saved matches yet. Finish a match and use its Save button.</p>`; return; }
      host.innerHTML = matches.map(m => `<div class="ssmc-card"><div class="ssmc-cardtop"><div><h3>${esc(m.title)}</h3><div class="ssmc-muted">${esc(m.public_code)} · ${esc(m.sport)} · ${new Date(m.created_at).toLocaleDateString()}</div></div><span class="ssmc-badge">${esc(statusLabel(m.status))}</span></div></div>`).join("");
    } catch (error) { host.textContent = error.message || "Could not load match history."; }
  }


  async function claimPlayer() {
    const code = $("ssmcClaimCode").value.trim().toUpperCase();
    const host = $("ssmcClaimResult");
    if (!code) { host.textContent = "Enter a claim code first."; return; }
    host.textContent = "Claiming profile…";
    try {
      const result = await API().claimPlayer(code);
      host.textContent = `Claimed ${result.player.displayName} (${result.player.publicId}). It is now linked to your account.`;
      host.classList.add("ssmc-good");
      $("ssmcClaimCode").value = "";
      await loadHistory();
    } catch (error) {
      host.textContent = error.message || "Could not claim this player profile.";
      host.classList.remove("ssmc-good");
    }
  }

  async function lookupPlayer() {
    const id = $("ssmcPlayerId").value.trim();
    const host = $("ssmcPlayerResult");
    if (!id) { host.textContent = "Enter a Player ID first."; return; }
    host.textContent = "Searching…";
    try {
      const data = await API().getPlayer(id);
      const player = data.player || {};
      const stats = data.careerStats || {};
      const statsHtml = Object.entries(stats).map(([sport, values]) => `<div class="ssmc-card"><h3>${esc(normalizeSportName(sport))}</h3><div class="ssmc-statline">${Object.entries(values).map(([key, value]) => `<span><b>${esc(key)}:</b> ${esc(value)}</span>`).join(" · ")}</div></div>`).join("") || `<p class="ssmc-muted">No verified career statistics yet.</p>`;
      const matchesHtml = (data.matches || []).map(m => `<div class="ssmc-statline">${esc(m.code)} · ${esc(m.sport)} · ${esc(statusLabel(m.status))}</div>`).join("") || `<p class="ssmc-muted">No match history yet.</p>`;
      host.innerHTML = `<div class="ssmc-card"><div class="ssmc-cardtop"><div><h3>${esc(player.displayName)}</h3><div class="ssmc-muted">${esc(player.publicId)} · ${player.isClaimed ? "Claimed player" : "Guest player"}</div></div></div><h4>Verified career totals</h4>${statsHtml}<h4>Match history</h4>${matchesHtml}</div>`;
    } catch (error) { host.textContent = error.message || "Player not found."; }
  }

  function observeProfileModal() {
    const modal = $("ssProfileModal");
    if (!modal || !window.MutationObserver) return;
    const observer = new MutationObserver(() => {
      if (!modal.classList.contains("hidden")) insertProfileButton();
    });
    observer.observe(modal, { attributes: true, attributeFilter: ["class"] });
  }

  function init() {
    injectStyles();
    injectModal();
    insertProfileButton();
    addScorerButtons();
    observeProfileModal();
    window.ssOpenMatchCenter = openMatchCenter;
    window.ssOpenSaveMatch = openSaveMatch;
    // The app hides/shows sport sections without reloading, so keep save buttons present.
    const observer = new MutationObserver(addScorerButtons);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
