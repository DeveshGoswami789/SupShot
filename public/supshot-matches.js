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
    draft: "Draft", pending_verification: "Waiting for player approvals", verified: "Player approvals complete",
    disputed: "Not approved", provisional: "Provisional"
  }[status] || status || "Unknown");

  let players = [];
  let rows = [];
  let currentSport = "cricket";
  let busy = false;
  let activeApprovalRequest = null;
  let finishCountdownTimer = null;
  let finishCountdownRemaining = 10;
  let finishFlowStarted = false;
  let currentMatchSaved = false;
  let pendingMatchCode = null;

  const statFields = {
    cricket: ["runs", "balls", "fours", "sixes", "outs", "battingInnings", "wickets", "ballsBowled", "runsConceded", "catches", "runOuts", "overs", "maidens"],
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
      .ss-finish-countdown{position:fixed;z-index:10080;top:14px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:12px;padding:10px 14px;border:1px solid #3b9b70;border-radius:14px;background:#10251e;color:#f4fff8;box-shadow:0 12px 35px #0008;font-weight:750;max-width:calc(100vw - 24px)}
      .ss-finish-countdown[hidden],.ss-save-restore[hidden]{display:none!important}.ss-finish-countdown strong{font-size:22px;min-width:22px;text-align:center;color:#72e5a9}.ss-finish-countdown button{border:1px solid #55bd88;border-radius:9px;background:#1b9b61;color:#fff;padding:7px 11px;font-weight:800;cursor:pointer;white-space:nowrap}
      .ss-save-restore{position:fixed;z-index:10090;right:18px;top:50%;transform:translateY(-50%);width:52px;height:52px;border:0;border-radius:50%;background:#16a36a;color:#fff;font-size:28px;font-weight:900;box-shadow:0 10px 30px #0008;cursor:pointer;animation:ssSaveTickFloat 2.4s ease-in-out infinite}
      .ssmc-modal.sssave-minimizing{animation:ssSaveSlideOut .42s cubic-bezier(.6,0,.9,.4) forwards}.ssmc-modal.sssave-restoring{animation:ssSaveSlideIn .48s cubic-bezier(.2,.8,.2,1) both}
      @keyframes ssSaveSlideOut{to{opacity:0;transform:translateX(110vw) scale(.22)}}@keyframes ssSaveSlideIn{from{opacity:0;transform:translateX(110vw) scale(.22)}to{opacity:1;transform:translateX(0) scale(1)}}@keyframes ssSaveTickFloat{0%,100%{transform:translateY(-50%)}50%{transform:translateY(calc(-50% - 8px))}}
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
        <section class="ssmc-panel active" data-ssmc-panel="inbox"><p class="ssmc-muted">Review statistics recorded for your SupShot player profiles. Accept or decline each player's stats request.</p><div id="ssmcInbox">Loading…</div></section>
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
        <div class="ssmc-head"><h2 id="ssSaveMatchTitle">Confirm Match Save</h2><button class="ssmc-close" type="button" data-sssave-close aria-label="Minimize confirmation">×</button></div>
        <p class="ssmc-muted">Confirming saves the final scorecard and sends a separate statistics approval request to every joined player linked to a SupShot account. Name-only players are not sent requests.</p>
        <div class="ssmc-field"><label for="ssSaveMatchTitleInput">Match title</label><input id="ssSaveMatchTitleInput" maxlength="80"></div>
        <div id="ssSaveParticipants"></div>
        <div class="ssmc-actions"><button class="ssmc-btn" type="button" id="ssSaveAddPlayer">＋ Add Player</button><button class="ssmc-btn primary" type="button" id="ssSaveSubmit">Confirm Save & Send Requests</button><button class="ssmc-btn" type="button" data-sssave-close>Later</button></div>
        <div id="ssSaveError" class="ssmc-error" role="status"></div><div id="ssSaveResult"></div>
      </div>`;
    document.body.appendChild(save);

    const countdown = document.createElement("div");
    countdown.id = "ssFinishCountdown";
    countdown.className = "ss-finish-countdown";
    countdown.hidden = true;
    countdown.setAttribute("role", "status");
    countdown.innerHTML = `<span>Match finished · Save and send requests in</span><strong id="ssFinishSeconds">10</strong><span>sec</span><button type="button" id="ssFinishSkip">Skip</button>`;
    document.body.appendChild(countdown);

    const restore = document.createElement("button");
    restore.id = "ssSaveRestore";
    restore.className = "ss-save-restore";
    restore.type = "button";
    restore.textContent = "✓";
    restore.title = "Reopen match save confirmation";
    restore.setAttribute("aria-label", "Reopen match save confirmation");
    restore.hidden = true;
    document.body.appendChild(restore);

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
    $("ssFinishSkip").addEventListener("click", finishCountdownNow);
    restore.addEventListener("click", restoreSaveMatch);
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

  function clearFinishCountdown() {
    if (finishCountdownTimer) clearInterval(finishCountdownTimer);
    finishCountdownTimer = null;
    const host = $("ssFinishCountdown");
    if (host) host.hidden = true;
  }

  function openSaveConfirmationFromFinish() {
    clearFinishCountdown();
    if (identity()?.mode !== "account") {
      if (typeof toast === "function") toast("Match finished. Sign in to save the scorecard and send player requests.");
      return;
    }
    openSaveMatch("cricket");
  }

  function finishCountdownNow() {
    if (!finishFlowStarted || currentMatchSaved) return;
    openSaveConfirmationFromFinish();
  }

  function startFinishCountdown() {
    if (finishFlowStarted || currentMatchSaved) return;
    const host = $("ssFinishCountdown");
    const seconds = $("ssFinishSeconds");
    if (!host || !seconds) return;
    finishFlowStarted = true;
    finishCountdownRemaining = 10;
    seconds.textContent = String(finishCountdownRemaining);
    host.hidden = false;
    if (finishCountdownTimer) clearInterval(finishCountdownTimer);
    finishCountdownTimer = setInterval(() => {
      finishCountdownRemaining -= 1;
      seconds.textContent = String(Math.max(0, finishCountdownRemaining));
      if (finishCountdownRemaining <= 0) openSaveConfirmationFromFinish();
    }, 1000);
  }

  function minimizeSaveMatch() {
    const modal = $("ssSaveMatchModal");
    if (!modal || modal.hidden) return;
    if (currentMatchSaved) {
      modal.hidden = true;
      $("ssSaveRestore").hidden = true;
      return;
    }
    modal.classList.remove("sssave-restoring");
    modal.classList.add("sssave-minimizing");
    $("ssSaveRestore").hidden = false;
    setTimeout(() => {
      modal.hidden = true;
      modal.classList.remove("sssave-minimizing");
    }, 430);
  }

  function restoreSaveMatch() {
    const modal = $("ssSaveMatchModal");
    if (!modal || currentMatchSaved) return;
    modal.hidden = false;
    modal.classList.remove("sssave-minimizing");
    modal.classList.add("sssave-restoring");
    $("ssSaveRestore").hidden = true;
    setTimeout(() => modal.classList.remove("sssave-restoring"), 500);
  }

  function closeSaveMatch() { minimizeSaveMatch(); }

  function resetCricketFinishFlow() {
    clearFinishCountdown();
    finishFlowStarted = false;
    currentMatchSaved = false;
    pendingMatchCode = null;
    const modal = $("ssSaveMatchModal");
    if (modal) { modal.hidden = true; modal.classList.remove("sssave-minimizing", "sssave-restoring"); }
    const restore = $("ssSaveRestore");
    if (restore) restore.hidden = true;
    const submit = $("ssSaveSubmit");
    if (submit) { submit.disabled = false; submit.textContent = "Confirm Save & Send Requests"; }
    const result = $("ssSaveResult");
    if (result) result.innerHTML = "";
  }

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
  if (
    typeof state === "undefined" ||
    !state.ended ||
    typeof calcStats !== "function" ||
    typeof getRoster !== "function"
  ) return [];

  const stats = calcStats();
  const participants = [];

  for (const [teamNo, teamName] of [
    [1, state.team1 || "Team A"],
    [2, state.team2 || "Team B"]
  ]) {
    const roster = getRoster(teamNo);
    const linked = state.linkedPlayers?.[teamNo] || [];

    roster.forEach((name, rosterIndex) => {
      const linkedPlayer = linked.find(
        p => Number(p.rosterIndex) === rosterIndex
      );

      // Name-only players are not submitted to Match Center.
      if (!linkedPlayer?.publicId) return;

      // Use the unique roster identity, never the display name.
      const playerKey = "T" + teamNo + "-P" + rosterIndex;

      const batting = stats.bat[playerKey] || {};
      const bowling = stats.bowl[playerKey] || {};

      participants.push({
        name,
        team: teamName,
        playerPublicId: linkedPlayer.publicId,
        playerKey,
        rosterIndex,
        stats: {
          runs: Number(batting.runs || 0),
          balls: Number(batting.balls || 0),
          fours: Number(batting.fours || 0),
          sixes: Number(batting.sixes || 0),
          outs: Number(batting.out || 0),
          battingInnings: Number(batting.innings?.length || ((Number(batting.balls || 0) > 0 || Number(batting.runs || 0) > 0 || Number(batting.out || 0) > 0) ? 1 : 0)),
          wickets: Number(bowling.wickets || 0),
          ballsBowled: Number(bowling.legalBalls ?? bowling.balls ?? 0),
          runsConceded: Number(bowling.runs || 0),
          overs: Number(((bowling.legalBalls ?? bowling.balls ?? 0) / 6).toFixed(2)),
          catches: 0,
          runOuts: 0,
          maidens: 0
        }
      });
    });
  }

  return participants;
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
    if (sport === "cricket" && currentMatchSaved) {
      if (typeof toast === "function") toast("This match has already been saved.");
      return;
    }
    clearFinishCountdown();
    finishFlowStarted = true;
    if (identity()?.mode !== "account") {
      if (typeof toast === "function") toast("Guest mode is for playing only. Sign in to save match records.");
      return;
    }
    currentSport = sport;
    $("ssSaveError").textContent = "";
    $("ssSaveResult").innerHTML = "";
    $("ssSaveSubmit").textContent = sport === "cricket" ? "Confirm Save & Send Requests" : "Save & Submit Match";
    $("ssSaveSubmit").disabled = false;
    $("ssSaveRestore").hidden = true;
    $("ssSaveMatchModal").classList.remove("sssave-minimizing", "sssave-restoring");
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
    host.innerHTML = currentSport === "cricket"
      ? `<h3 style="margin:12px 0 4px">Joined SupShot players</h3><p class="ssmc-muted">Only players linked to a SupShot Player ID appear here and receive an individual approval request. Name-only players remain part of the scorecard and are not linked to any account.</p>`
      : `<h3 style="margin:12px 0 4px">Players & individual stats</h3><p class="ssmc-muted">Choose an existing player profile or leave it on “Create guest profile”. For football and basketball, enter each player's stats below; the scorer currently records team totals.</p>`;
    const fields = statFields[currentSport] || [];
$("ssSaveAddPlayer").hidden = currentSport === "cricket";
    rows.forEach((row, index) => {
      const profileOptions = players.map(p =>
  `<option value="${esc(p.id)}" ${row.playerId === p.id ? "selected" : ""}>${esc(p.name)} · ${esc(p.publicId)}</option>`
).join("");

const profileControl = currentSport === "cricket"
  ? `<div class="ssmc-field">
       <label>Registered Player ID</label>
       <input value="${esc(row.playerPublicId || "")}" readonly>
     </div>`
  : `<div class="ssmc-field">
       <label>Player profile</label>
       <select data-row-profile>
         <option value="">＋ Create guest profile</option>
         ${profileOptions}
       </select>
     </div>`;

const statInputs = fields.map(field =>
  `<label class="ssmc-field"><span>${esc(field)}</span><input type="number" min="0" step="any" data-stat="${esc(field)}" value="${Number(row.stats?.[field] || 0)}"></label>`
).join("");

const card = document.createElement("div");
card.className = "ssmc-player";

card.innerHTML = `
  <div class="ssmc-playergrid">
    <div class="ssmc-field">
      <label>Player name</label>
      <input data-row-name value="${esc(row.name)}" maxlength="40" placeholder="Player name" ${currentSport === "cricket" ? "readonly" : ""}>
    </div>
    <div class="ssmc-field">
      <label>Team</label>
      <input data-row-team value="${esc(row.team)}" maxlength="40" placeholder="Team name" ${currentSport === "cricket" ? "readonly" : ""}>
    </div>
    ${profileControl}
  </div>
  <details>
    <summary>Individual statistics</summary>
    <div class="ssmc-stats">${statInputs}</div>
  </details>
  <div class="ssmc-actions">
    <button type="button" class="ssmc-btn danger" data-remove-row>Remove player</button>
  </div>`;
      card.querySelector("[data-row-name]").addEventListener("input", e => { rows[index].name = e.target.value; });
      card.querySelector("[data-row-team]").addEventListener("input", e => { rows[index].team = e.target.value; });
      const profileSelect = card.querySelector("[data-row-profile]");
if (profileSelect) {
  profileSelect.addEventListener("change", e => {
    rows[index].playerId = e.target.value || null;
  });
}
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
    const minimumPlayers = currentSport === "cricket" ? 0 : 2;
    if (rows.length < minimumPlayers || rows.length > 60) {
      $("ssSaveError").textContent = "A match needs 2–60 players.";
      return;
    }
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
        if (currentSport === "cricket") {
  const playerPublicId = String(row.playerPublicId || "").trim();

  if (!playerPublicId) {
    throw new Error("Registered player ID is missing.");
  }

  if (usedIds.has(playerPublicId.toLowerCase())) {
    throw new Error("The same registered player is selected more than once.");
  }

  usedIds.add(playerPublicId.toLowerCase());

  const stats = {};
  for (const field of statFields[currentSport]) {
    const value = Number(row.stats?.[field] || 0);
    if (!Number.isFinite(value) || value < 0 || value > 1000000) {
      throw new Error(`Invalid ${field} value for ${row.name}`);
    }
    stats[field] = value;
  }

  participants.push({
    playerPublicId,
    teamKey: String(row.team).trim(),
    stats
  });

  continue;
}

let playerId = row.playerId;
if (!playerId) {
  const guest = await api.createGuestPlayer(String(row.name).trim());
  playerId = guest.player.id;
  claimCodes.push({
    name: row.name,
    publicId: guest.player.publicId,
    claimCode: guest.claimCode
  });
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

      const title = $("ssSaveMatchTitleInput").value.trim() || "Friendly match";
      let code = pendingMatchCode;
      if (!code) {
        const created = await api.createMatch({
          sport: currentSport,
          title,
          participants
        });
        code = created.match.code;
        pendingMatchCode = code;
      }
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
      $("ssSaveResult").innerHTML = `<div class="${resultClass}"><b>${submitted.accepted === false ? "Match saved, but automatic checks rejected its statistics" : "Match saved successfully!"}</b><br>Match code: <b>${esc(code)}</b><br>Status: <b>${esc(stateLabel)}</b>${resultMessage}<br>Individual requests are now available in each linked player's account.${claimHtml}</div>`;
      button.textContent = "Saved";
      button.disabled = true;
      currentMatchSaved = true;
      pendingMatchCode = null;
      $("ssSaveRestore").hidden = true;
      await loadInbox();
    } catch (error) {
      $("ssSaveError").textContent = error.message || "Could not save this match.";
      button.textContent = currentSport === "cricket" ? "Confirm Save & Send Requests" : "Save & Submit Match";
    } finally {
      busy = false;
      button.disabled = currentMatchSaved;
    }
  }

  async function loadInbox() {
    const host = $("ssmcInbox");
    if (!host) return;
    host.textContent = "Loading…";
    try {
      const data = await API().getMatchInbox();
      const matches = data.matches || [];
      const requests = [];
      for (const match of matches) {
        for (const player of (match.participants || [])) {
          if (player.isMine && !player.playerDecision) requests.push({ match, player });
        }
      }
      if (!requests.length) {
        host.textContent = "No one added you in any matches, Check later";
        return;
      }
      host.replaceChildren();
      for (const request of requests) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ssmc-btn";
        button.style.cssText = "display:flex;width:100%;justify-content:space-between;align-items:center;text-align:left;margin:8px 0;gap:10px";
        const label = document.createElement("span");
        label.textContent = `${request.match.code} · ${request.player.displayName}`;
        const meta = document.createElement("small");
        meta.className = "ssmc-muted";
        meta.textContent = request.match.sport;
        button.append(label, meta);
        button.addEventListener("click", () => openApprovalDetail(request));
        host.appendChild(button);
      }
    } catch (error) {
      host.textContent = error.message || "Could not load player-stat requests.";
    }
  }

  function statValue(stats, key) {
    const value = Number(stats?.[key] || 0);
    return Number.isFinite(value) ? value : 0;
  }

  function appendStatGroup(host, heading, fields, stats) {
    const section = document.createElement("section");
    section.className = "ssmc-card";
    const title = document.createElement("h3");
    title.textContent = heading;
    section.appendChild(title);
    const line = document.createElement("div");
    line.className = "ssmc-statline";
    for (const [key, label] of fields) {
      const item = document.createElement("span");
      item.textContent = `${label}: ${statValue(stats, key)}`;
      line.appendChild(item);
    }
    section.appendChild(line);
    host.appendChild(section);
  }

  function openApprovalDetail(request) {
    activeApprovalRequest = request;
    const { match, player } = request;
    const host = $("ssmcInbox");
    const detail = document.createElement("div");
    detail.className = "ssmc-card";

    const identityRow = document.createElement("div");
    identityRow.className = "ssmc-cardtop";
    identityRow.style.alignItems = "center";
    const identityInfo = document.createElement("div");
    identityInfo.style.cssText = "display:flex;align-items:center;gap:11px;min-width:0";
    if (player.photoUrl) {
      const photo = document.createElement("img");
      photo.src = player.photoUrl;
      photo.alt = "Player profile";
      photo.style.cssText = "width:56px;height:56px;object-fit:cover;border-radius:50%";
      identityInfo.appendChild(photo);
    }
    const playerText = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = player.displayName || "Player";
    const username = document.createElement("div");
    username.className = "ssmc-muted";
    username.textContent = player.username ? `@${player.username}` : player.publicId;
    playerText.append(name, username);
    identityInfo.appendChild(playerText);
    identityRow.appendChild(identityInfo);
    detail.appendChild(identityRow);

    const matchInfo = document.createElement("p");
    matchInfo.className = "ssmc-muted";
    matchInfo.textContent = `${match.code} · ${match.title} · ${match.sport} · ${match.completedAt ? new Date(match.completedAt).toLocaleString() : "Date unavailable"}`;
    detail.appendChild(matchInfo);

    const result = match.result || {};
    const scorecard = document.createElement("section");
    scorecard.className = "ssmc-card";
    const scoreTitle = document.createElement("h3");
    scoreTitle.textContent = "Match scorecard summary";
    scorecard.appendChild(scoreTitle);
    const scoreText = document.createElement("div");
    scoreText.className = "ssmc-statline";
    const scoreParts = [];
    if (result.firstInningsRuns !== undefined || result.currentRuns !== undefined) {
      if (result.team1) scoreParts.push(`${result.team1}: ${result.firstInningsRuns ?? "—"}`);
      if (result.team2) scoreParts.push(`${result.team2}: ${result.currentRuns ?? "—"}/${result.wickets ?? "—"}`);
      if (result.overs !== undefined) scoreParts.push(`Overs: ${result.overs}`);
    } else if (result.scoreA !== undefined || result.scoreB !== undefined) {
      scoreParts.push(`${result.team1 || "Team A"}: ${result.scoreA ?? 0}`);
      scoreParts.push(`${result.team2 || "Team B"}: ${result.scoreB ?? 0}`);
    } else if (result.pointsA !== undefined || result.pointsB !== undefined) {
      scoreParts.push(`${result.player1 || "Player 1"}: ${result.pointsA ?? 0}`);
      scoreParts.push(`${result.player2 || "Player 2"}: ${result.pointsB ?? 0}`);
      if (result.gamesA !== undefined || result.gamesB !== undefined) scoreParts.push(`Games: ${result.gamesA ?? 0}-${result.gamesB ?? 0}`);
    }
    if (result.result) scoreParts.push(`Result: ${result.result}`);
    scoreText.textContent = scoreParts.length ? scoreParts.join(" · ") : "Score summary was not included with this match.";
    scorecard.appendChild(scoreText);
    detail.appendChild(scorecard);

    appendStatGroup(detail, "Batting statistics", [
      ["runs", "Runs"], ["balls", "Balls faced"], ["fours", "Fours"], ["sixes", "Sixes"], ["outs", "Times out"]
    ], player.stats);
    appendStatGroup(detail, "Bowling statistics", [
      ["ballsBowled", "Legal balls bowled"], ["runsConceded", "Runs conceded"], ["wickets", "Wickets"]
    ], player.stats);

    const actions = document.createElement("div");
    actions.className = "ssmc-actions";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "ssmc-btn";
    back.textContent = "← Back to request list";
    back.addEventListener("click", loadInbox);
    const accept = document.createElement("button");
    accept.type = "button";
    accept.className = "ssmc-btn primary";
    accept.textContent = "Accept";
    const decline = document.createElement("button");
    decline.type = "button";
    decline.className = "ssmc-btn danger";
    decline.textContent = "Decline";
    accept.addEventListener("click", () => decidePlayer(match.code, player.playerId, "confirm", accept, decline));
    decline.addEventListener("click", () => decidePlayer(match.code, player.playerId, "dispute", accept, decline));
    actions.append(back, accept, decline);
    detail.appendChild(actions);

    host.replaceChildren(detail);
    notice("");
  }

  async function decidePlayer(code, playerId, decision, acceptButton, declineButton) {
    if (acceptButton?.disabled || declineButton?.disabled) return;
    if (acceptButton) acceptButton.disabled = true;
    if (declineButton) declineButton.disabled = true;
    try {
      await API().verifyPlayerStats(code, playerId, decision, "");
      notice(
        decision === "confirm"
          ? "Stats accepted. They will now count toward this player's career totals."
          : "Stats declined. They will not be added to this player's career totals.",
        decision === "confirm"
      );
      activeApprovalRequest = null;
      await loadInbox();
      await loadHistory();
    } catch (error) {
      notice(error.message || "Could not submit your stats decision.");
      if (acceptButton) acceptButton.disabled = false;
      if (declineButton) declineButton.disabled = false;
    }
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
    window.ssCricketMatchFinished = startFinishCountdown;
    window.ssResetCricketFinishFlow = resetCricketFinishFlow;
    // The app hides/shows sport sections without reloading, so keep save buttons present.
    const observer = new MutationObserver(addScorerButtons);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
