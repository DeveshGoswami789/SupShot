/* SupShot Account + Player Profile API helper.
   Include this script in the existing index.html after the page's main scripts:
   <script src="/public/profile-api.js" defer></script>
*/
(() => {
    "use strict";

    const request = async (url, options = {}) => {
        const response = await fetch(url, {
            credentials: "same-origin",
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
        logout: () => request("/api/auth/logout", { method: "POST", body: "{}" }),
        me: () => request("/api/me"),
        checkPlayerId: playerId => request(`/api/players/check-id?playerId=${encodeURIComponent(playerId)}`),
        searchPlayers: q => request(`/api/players/search?q=${encodeURIComponent(q)}`),
        createPlayer: (displayName, playerId) => request("/api/players", {
            method: "POST", body: JSON.stringify({ displayName, playerId })
        }),
        createGuestPlayer: (displayName, playerId) => request("/api/players/guest", {
            method: "POST", body: JSON.stringify({ displayName, playerId })
        }),
        claimPlayer: claimCode => request("/api/players/claim", {
            method: "POST", body: JSON.stringify({ claimCode })
        }),
        getPlayer: publicId => request(`/api/players/${encodeURIComponent(publicId)}`),
        createMatch: payload => request("/api/matches", {
            method: "POST", body: JSON.stringify(payload)
        }),
        submitMatch: (code, result, markProvisional = false) => request(
            `/api/matches/${encodeURIComponent(code)}/submit`,
            { method: "POST", body: JSON.stringify({ result, markProvisional }) }
        ),
        verifyMatch: (code, decision, note = "") => request(
            `/api/matches/${encodeURIComponent(code)}/verify`,
            { method: "POST", body: JSON.stringify({ decision, note }) }
        ),
        getMatch: code => request(`/api/matches/${encodeURIComponent(code)}`)
    });
})();
