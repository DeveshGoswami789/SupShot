/* SupShot Account + Player Profile API helper.
   Include this script in the existing index.html after the page's main scripts:
   <script src="/public/profile-api.js" defer></script>
*/
(() => {
    "use strict";
const API_BASE_URL =
    (window.location.hostname === "localhost" ||
     window.location.hostname === "127.0.0.1")
        ? "http://localhost:3000"
        : "https://supshot-backend.onrender.com";

    const request = async (url, options = {}) => {
       const response = await fetch(`${API_BASE_URL}${url}`, {
    credentials: "include",
            ...options,
            headers: {
                "Content-Type": "application/json",
                ...(options.headers || {})
            }
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error || data.message || `Request failed (${response.status})`);
        }
        return data;
    };

    window.SupShotProfiles = Object.freeze({
        register: (email, username, password) => request("/api/auth/register", {
            method: "POST", body: JSON.stringify({ email, username, password })
        }),
        login: (login, password) => request("/api/auth/login", {
            method: "POST", body: JSON.stringify({ login, password })
        }),
        googleLogin: credential => request("/api/auth/google", {
    method: "POST",
    body: JSON.stringify({ credential })
}),
        logout: () => request("/api/auth/logout", { method: "POST", body: "{}" }),
        me: () => request("/api/me"),
completeProfile: fullName => request("/api/profile/complete", {
    method: "POST",
    body: JSON.stringify({ fullName })
}),

checkPlayerId: publicId => request(
    `/api/players/check/${encodeURIComponent(publicId)}`,
    { method: "GET" }
),
       createPlayer: (displayName, publicId) => request("/api/players", {
    method: "POST",
    body: JSON.stringify({ displayName, publicId })
}),

removePlayer: publicId => request(
    `/api/players/${encodeURIComponent(publicId)}`,
    { method: "DELETE" }
),
        createGuestPlayer: displayName => request("/api/players/guest", {
            method: "POST", body: JSON.stringify({ displayName })
        }),
        claimPlayer: claimCode => request("/api/players/claim", {
            method: "POST", body: JSON.stringify({ claimCode })
        }),
        getPlayer: publicId => request(`/api/players/${encodeURIComponent(publicId)}`),
        createMatch: payload => request("/api/matches", {
            method: "POST", body: JSON.stringify(payload)
        }),
        startTelemetry: () => request("/api/telemetry/start", {
            method: "POST", body: "{}"
        }),
        sendTelemetryEvent: (sessionId, sequenceNo, eventType, deliveryRef = null) =>
            request(`/api/telemetry/${encodeURIComponent(sessionId)}/event`, {
                method: "POST",
                body: JSON.stringify({ sequenceNo, eventType, deliveryRef })
            }),
        submitMatch: (code, result, markProvisional = false, telemetrySessionId = null) => request(
            `/api/matches/${encodeURIComponent(code)}/submit`,
            { method: "POST", body: JSON.stringify({ result, markProvisional, telemetrySessionId }) }
        ),
        verifyMatch: (code, decision, note = "") => request(
            `/api/matches/${encodeURIComponent(code)}/verify`,
            { method: "POST", body: JSON.stringify({ decision, note }) }
        ),
        verifyPlayerStats: (code, playerId, decision, note = "") => request(
            `/api/matches/${encodeURIComponent(code)}/player-verify`,
            { method: "POST", body: JSON.stringify({ playerId, decision, note }) }
        ),
        getMatchInbox: () => request("/api/matches/inbox"),
        getMyMatches: () => request("/api/matches/mine"),
        getMatch: code => request(`/api/matches/${encodeURIComponent(code)}`)
    });
})();
