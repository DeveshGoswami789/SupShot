const express = require("express");
const crypto = require("node:crypto");
const router = express.Router();

const SESSION_DAYS = 14;
const SPORT_STATS = {
    cricket: ["runs", "balls", "fours", "sixes", "wickets", "catches", "runOuts", "overs", "maidens"],
    football: ["goals", "assists", "shots", "yellowCards", "redCards", "minutes", "saves"],
    basketball: ["points", "rebounds", "assists", "steals", "blocks", "fouls"],
    badminton: ["points", "gamesWon"],
    table_tennis: ["points", "gamesWon"]
};

const uid = () => crypto.randomUUID();
const randomCode = (bytes = 9) => crypto.randomBytes(bytes).toString("base64url").toUpperCase();
const sha256 = value => crypto.createHash("sha256").update(value).digest("hex");
const futureDate = days => new Date(Date.now() + days * 86400000).toISOString();
const nowIso = () => new Date().toISOString();

function getDb(req) {
    return req.app.locals.db;
}

function parseCookies(req) {
    const cookies = {};
    for (const part of (req.headers.cookie || "").split(";")) {
        const index = part.indexOf("=");
        if (index <= 0) continue;
        const key = part.slice(0, index).trim();
        const rawValue = part.slice(index + 1).trim();
        try {
            cookies[key] = decodeURIComponent(rawValue);
        } catch {
            cookies[key] = rawValue;
        }
    }
    return cookies;
}

function setSessionCookie(res, token) {
    const flags = [
        `ss_session=${encodeURIComponent(token)}`,
        "HttpOnly", "SameSite=Lax", "Path=/",
        `Max-Age=${SESSION_DAYS * 86400}`
    ];
    if (process.env.NODE_ENV === "production" || process.env.COOKIE_SECURE === "true") {
        flags.push("Secure");
    }
    res.setHeader("Set-Cookie", flags.join("; "));
}

function clearSessionCookie(res) {
    const flags = ["ss_session=", "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"];
    if (process.env.NODE_ENV === "production" || process.env.COOKIE_SECURE === "true") {
        flags.push("Secure");
    }
    res.setHeader("Set-Cookie", flags.join("; "));
}

function safeEqual(a, b) {
    const left = Buffer.from(String(a));
    const right = Buffer.from(String(b));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
    const key = await new Promise((resolve, reject) => {
        crypto.scrypt(password, salt, 64, (error, derivedKey) => {
            if (error) reject(error);
            else resolve(derivedKey);
        });
    });
    return `scrypt$${salt}$${Buffer.from(key).toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
    const [scheme, salt, expected] = String(storedHash || "").split("$");
    if (scheme !== "scrypt" || !salt || !expected) return false;
    const actualHash = await hashPassword(password, salt);
    return safeEqual(actualHash.split("$")[2], expected);
}

async function requireAuth(req, res, next) {
    try {
        const token = parseCookies(req).ss_session;
        if (!token) return res.status(401).json({ success: false, error: "Login required" });

        const db = getDb(req);
        const result = await db.execute({
            sql: `SELECT u.id, u.email, u.username
                  FROM sessions s JOIN users u ON u.id = s.user_id
                  WHERE s.token_hash = ? AND s.expires_at > ?`,
            args: [sha256(token), nowIso()]
        });

        if (!result.rows.length) {
            clearSessionCookie(res);
            return res.status(401).json({ success: false, error: "Session expired. Please log in again." });
        }

        req.user = result.rows[0];
        req.sessionTokenHash = sha256(token);
        next();
    } catch (error) {
        console.error("Authentication error:", error.message);
        res.status(500).json({ success: false, error: "Authentication service error" });
    }
}

function validDisplayName(value) {
    return typeof value === "string" && value.trim().length >= 2 && value.trim().length <= 40;
}

function normalizePlayerId(value) {
    return String(value || "").trim().toUpperCase();
}

function validPlayerId(value) {
    return /^[A-Z0-9_]{3,20}$/.test(value);
}

function cleanStats(sport, input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("Each participant must have a valid stats object");
    }
    const allowed = SPORT_STATS[sport];
    if (!allowed) throw new Error("Unsupported sport");

    const cleaned = {};
    for (const [key, value] of Object.entries(input)) {
        if (!allowed.includes(key)) continue;
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0 || number > 1000000) {
            throw new Error(`Invalid statistic: ${key}`);
        }
        cleaned[key] = number;
    }
    return cleaned;
}

async function writeAudit(db, actorId, entityType, entityId, action, details = {}) {
    await db.execute({
        sql: `INSERT INTO audit_log
              (id, actor_user_id, entity_type, entity_id, action, details_json)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [uid(), actorId || null, entityType, entityId, action, JSON.stringify(details)]
    });
}

// Register a new login account. Account and player profile are separate identities.
router.post("/auth/register", async (req, res) => {
    try {
        const db = getDb(req);
        const email = String(req.body.email || "").trim().toLowerCase();
        const username = String(req.body.username || "").trim();
        const password = String(req.body.password || "");

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ success: false, error: "Enter a valid email address" });
        }
        if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
            return res.status(400).json({ success: false, error: "Username must be 3–20 letters, numbers or underscores" });
        }
        if (password.length < 10 || password.length > 128) {
            return res.status(400).json({ success: false, error: "Password must be 10–128 characters" });
        }

        const userId = uid();
        const passwordHash = await hashPassword(password);
        await db.execute({
            sql: "INSERT INTO users (id, email, username, password_hash) VALUES (?, ?, ?, ?)",
            args: [userId, email, username, passwordHash]
        });

        const token = randomCode(32);
        await db.execute({
            sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
            args: [uid(), userId, sha256(token), futureDate(SESSION_DAYS)]
        });
        setSessionCookie(res, token);
        res.status(201).json({ success: true, user: { id: userId, email, username } });
    } catch (error) {
        if (/UNIQUE/i.test(String(error))) {
            return res.status(409).json({ success: false, error: "Email or username already exists" });
        }
        console.error("Registration error:", error.message);
        res.status(500).json({ success: false, error: "Could not create account" });
    }
});

router.post("/auth/login", async (req, res) => {
    try {
        const db = getDb(req);
        const login = String(req.body.login || "").trim();
        const password = String(req.body.password || "");
        const result = await db.execute({
            sql: `SELECT id, email, username, password_hash FROM users
                  WHERE email = ? COLLATE NOCASE OR username = ? COLLATE NOCASE LIMIT 1`,
            args: [login, login]
        });

        if (!result.rows.length || !(await verifyPassword(password, result.rows[0].password_hash))) {
            return res.status(401).json({ success: false, error: "Incorrect login details" });
        }

        const user = result.rows[0];
        const token = randomCode(32);
        await db.execute({
            sql: "INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)",
            args: [uid(), user.id, sha256(token), futureDate(SESSION_DAYS)]
        });
        setSessionCookie(res, token);
        res.json({ success: true, user: { id: user.id, email: user.email, username: user.username } });
    } catch (error) {
        console.error("Login error:", error.message);
        res.status(500).json({ success: false, error: "Could not log in" });
    }
});

router.post("/auth/logout", requireAuth, async (req, res) => {
    try {
        await getDb(req).execute({
            sql: "DELETE FROM sessions WHERE token_hash = ?",
            args: [req.sessionTokenHash]
        });
        clearSessionCookie(res);
        res.json({ success: true, message: "Logged out successfully" });
    } catch (error) {
        console.error("Logout error:", error.message);
        res.status(500).json({ success: false, error: "Could not log out" });
    }
});

router.get("/me", requireAuth, async (req, res) => {
    try {
        const result = await getDb(req).execute({
            sql: `SELECT id, public_id, display_name, is_claimed, created_at
                  FROM player_profiles WHERE owner_user_id = ? ORDER BY created_at DESC`,
            args: [req.user.id]
        });
        res.json({ success: true, user: req.user, players: result.rows });
    } catch (error) {
        console.error("Profile lookup error:", error.message);
        res.status(500).json({ success: false, error: "Could not load account" });
    }
});

// Check whether a player-chosen public ID is available.
router.get("/players/check-id", async (req, res) => {
    try {
        const playerId = normalizePlayerId(req.query.playerId);
        if (!validPlayerId(playerId)) return res.status(400).json({ success: false, available: false, error: "Use 3–20 letters, numbers or underscores" });
        const found = await getDb(req).execute({
            sql: "SELECT 1 FROM player_profiles WHERE UPPER(public_id) = ? LIMIT 1", args: [playerId]
        });
        res.json({ success: true, playerId, available: found.rows.length === 0 });
    } catch (error) {
        console.error("Player ID check error:", error.message);
        res.status(500).json({ success: false, error: "Could not check Player ID" });
    }
});

// Public player search by display name or unique Player ID. Internal manual entries are excluded.
router.get("/players/search", async (req, res) => {
    try {
        const q = String(req.query.q || "").trim();
        if (q.length < 2) return res.json({ success: true, players: [] });
        const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
        const found = await getDb(req).execute({
            sql: `SELECT public_id, display_name, is_claimed FROM player_profiles
                  WHERE public_id NOT LIKE 'MAN-%' AND (display_name LIKE ? ESCAPE '\\' OR public_id LIKE ? ESCAPE '\\')
                  ORDER BY CASE WHEN UPPER(public_id) = UPPER(?) THEN 0 ELSE 1 END, display_name LIMIT 20`,
            args: [like, like, q]
        });
        res.json({ success: true, players: found.rows.map(row => ({ publicId: row.public_id, displayName: row.display_name, isClaimed: Boolean(row.is_claimed) })) });
    } catch (error) {
        console.error("Player search error:", error.message);
        res.status(500).json({ success: false, error: "Could not search players" });
    }
});

router.post("/players", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const displayName = String(req.body.displayName || "").trim();
        const publicId = normalizePlayerId(req.body.playerId);
        if (!validDisplayName(displayName)) {
            return res.status(400).json({ success: false, error: "Player name must be 2–40 characters" });
        }
        if (!validPlayerId(publicId)) {
            return res.status(400).json({ success: false, error: "Player ID must be 3–20 letters, numbers or underscores" });
        }

        const id = uid();
        await db.execute({
            sql: `INSERT INTO player_profiles
                  (id, public_id, display_name, owner_user_id, is_claimed, created_by_user_id)
                  VALUES (?, ?, ?, ?, 1, ?)`,
            args: [id, publicId, displayName, req.user.id, req.user.id]
        });
        await writeAudit(db, req.user.id, "player", id, "created");
        res.status(201).json({ success: true, player: { id, publicId, displayName, isClaimed: true } });
    } catch (error) {
        if (/UNIQUE/i.test(String(error))) return res.status(409).json({ success: false, error: "That Player ID is already taken. Choose another one." });
        console.error("Player creation error:", error.message);
        res.status(500).json({ success: false, error: "Could not create player profile" });
    }
});

// A guest player can be added to a match before they create an account.
router.post("/players/guest", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const displayName = String(req.body.displayName || "").trim();
        const publicId = normalizePlayerId(req.body.playerId);
        if (!validDisplayName(displayName)) {
            return res.status(400).json({ success: false, error: "Player name must be 2–40 characters" });
        }
        if (!validPlayerId(publicId)) {
            return res.status(400).json({ success: false, error: "Player ID must be 3–20 letters, numbers or underscores" });
        }

        const id = uid();
        const claimCode = randomCode(8);
        await db.execute({
            sql: `INSERT INTO player_profiles
                  (id, public_id, display_name, is_claimed, created_by_user_id)
                  VALUES (?, ?, ?, 0, ?)`,
            args: [id, publicId, displayName, req.user.id]
        });
        await db.execute({
            sql: `INSERT INTO player_claim_codes
                  (id, player_id, code_hash, expires_at, created_by_user_id)
                  VALUES (?, ?, ?, ?, ?)`,
            args: [uid(), id, sha256(claimCode), futureDate(30), req.user.id]
        });
        await writeAudit(db, req.user.id, "player", id, "guest_created");
        res.status(201).json({
            success: true,
            player: { id, publicId, displayName, isClaimed: false },
            claimCode
        });
    } catch (error) {
        if (/UNIQUE/i.test(String(error))) return res.status(409).json({ success: false, error: "That Player ID is already taken. Choose another one." });
        console.error("Guest player creation error:", error.message);
        res.status(500).json({ success: false, error: "Could not create guest player" });
    }
});

router.post("/players/claim", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const claimCode = String(req.body.claimCode || "").trim().toUpperCase();
        if (!/^[A-Z0-9_-]{8,24}$/.test(claimCode)) {
            return res.status(400).json({ success: false, error: "Invalid claim code" });
        }

        const result = await db.execute({
            sql: `SELECT c.id AS claim_id, c.player_id, p.display_name, p.public_id
                  FROM player_claim_codes c
                  JOIN player_profiles p ON p.id = c.player_id
                  WHERE c.code_hash = ? AND c.used_at IS NULL
                    AND c.expires_at > ? AND p.is_claimed = 0`,
            args: [sha256(claimCode), nowIso()]
        });
        if (!result.rows.length) {
            return res.status(404).json({ success: false, error: "Claim code is invalid, expired or already used" });
        }

        const row = result.rows[0];
        // Conditional update ensures the same guest profile cannot be claimed twice.
        const claim = await db.execute({
            sql: `UPDATE player_profiles SET owner_user_id = ?, is_claimed = 1, claimed_at = ?
                  WHERE id = ? AND is_claimed = 0`,
            args: [req.user.id, nowIso(), row.player_id]
        });
        if (Number(claim.rowsAffected || 0) !== 1) {
            return res.status(409).json({ success: false, error: "This player profile has already been claimed" });
        }
        await db.execute({
            sql: "UPDATE player_claim_codes SET used_at = ? WHERE id = ? AND used_at IS NULL",
            args: [nowIso(), row.claim_id]
        });
        await writeAudit(db, req.user.id, "player", row.player_id, "claimed");
        res.json({
            success: true,
            player: { id: row.player_id, publicId: row.public_id, displayName: row.display_name, isClaimed: true }
        });
    } catch (error) {
        console.error("Player claim error:", error.message);
        res.status(500).json({ success: false, error: "Could not claim player profile" });
    }
});

router.get("/players/:publicId", async (req, res) => {
    try {
        const db = getDb(req);
        const found = await db.execute({
            sql: `SELECT id, public_id, display_name, is_claimed, created_at
                  FROM player_profiles WHERE public_id = ?`,
            args: [req.params.publicId]
        });
        if (!found.rows.length) return res.status(404).json({ success: false, error: "Player not found" });

        const player = found.rows[0];
        if (String(player.public_id).startsWith("MAN-")) return res.status(404).json({ success: false, error: "Manual match-only players do not have career profiles" });
        const matchRows = await db.execute({
            sql: `SELECT m.public_code, m.sport, m.title, m.status, m.completed_at,
                         mp.team_key, mp.stats_json
                  FROM match_participants mp JOIN matches m ON m.id = mp.match_id
                  WHERE mp.player_id = ? ORDER BY m.created_at DESC LIMIT 50`,
            args: [player.id]
        });

        const careerStats = {};
        for (const row of matchRows.rows) {
            if (row.status !== "verified") continue;
            if (!careerStats[row.sport]) careerStats[row.sport] = { matches: 0 };
            careerStats[row.sport].matches += 1;
            const stats = JSON.parse(row.stats_json || "{}");
            for (const [key, value] of Object.entries(stats)) {
                if (typeof value === "number") {
                    careerStats[row.sport][key] = (careerStats[row.sport][key] || 0) + value;
                }
            }
        }

        res.json({
            success: true,
            player: {
                publicId: player.public_id,
                displayName: player.display_name,
                isClaimed: Boolean(player.is_claimed),
                createdAt: player.created_at
            },
            careerStats,
            matches: matchRows.rows.map(row => ({
                code: row.public_code,
                sport: row.sport,
                title: row.title,
                status: row.status,
                completedAt: row.completed_at,
                team: row.team_key,
                stats: JSON.parse(row.stats_json || "{}")
            }))
        });
    } catch (error) {
        console.error("Public player lookup error:", error.message);
        res.status(500).json({ success: false, error: "Could not load player profile" });
    }
});

router.post("/matches", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const sport = String(req.body.sport || "");
        const title = String(req.body.title || "Friendly match").trim().slice(0, 80) || "Friendly match";
        const participants = req.body.participants;
        const verifierUserId = req.body.verifierUserId ? String(req.body.verifierUserId) : null;

        if (!SPORT_STATS[sport]) return res.status(400).json({ success: false, error: "Unsupported sport" });
        if (!Array.isArray(participants) || participants.length < 2 || participants.length > 60) {
            return res.status(400).json({ success: false, error: "A match needs 2–60 participants" });
        }
        if (verifierUserId === req.user.id) {
            return res.status(400).json({ success: false, error: "Verifier must be a different account" });
        }

        const seenPlayers = new Set();
        const cleanedParticipants = [];
        for (const participant of participants) {
            if (!participant || !validDisplayName(String(participant.teamKey || ""))) {
                return res.status(400).json({ success: false, error: "Each participant needs a valid teamKey" });
            }
            let playerId = typeof participant.playerId === "string" ? participant.playerId : "";
            let isManual = false;
            if (participant.type === "manual" || (!playerId && participant.manualName)) {
                const manualName = String(participant.manualName || "").trim();
                if (!validDisplayName(manualName)) return res.status(400).json({ success: false, error: "Manual player name must be 2–40 characters" });
                playerId = uid();
                const internalPublicId = `MAN-${randomCode(8)}`;
                await db.execute({
                    sql: `INSERT INTO player_profiles (id, public_id, display_name, owner_user_id, is_claimed, created_by_user_id) VALUES (?, ?, ?, NULL, 0, ?)`,
                    args: [playerId, internalPublicId, manualName, req.user.id]
                });
                isManual = true;
            } else {
                if (!playerId) return res.status(400).json({ success: false, error: "Choose a saved player or enter a manual name" });
                const playerExists = await db.execute({ sql: "SELECT id FROM player_profiles WHERE id = ? AND public_id NOT LIKE 'MAN-%'", args: [playerId] });
                if (!playerExists.rows.length) return res.status(400).json({ success: false, error: "Unknown player in match roster" });
            }
            if (seenPlayers.has(playerId)) return res.status(400).json({ success: false, error: "A player cannot appear twice in the same match" });
            seenPlayers.add(playerId);
            cleanedParticipants.push({ id: uid(), playerId, teamKey: String(participant.teamKey).trim(), stats: isManual ? {} : cleanStats(sport, participant.stats || {}) });
        }

        const matchId = uid();
        const publicCode = `M-${randomCode(6)}`;
        const initialStatus = verifierUserId ? "draft" : "provisional";
        const statements = [{
            sql: `INSERT INTO matches
                  (id, public_code, sport, title, created_by_user_id, verifier_user_id, status)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`,
            args: [matchId, publicCode, sport, title, req.user.id, verifierUserId, initialStatus]
        }];
        for (const participant of cleanedParticipants) {
            statements.push({
                sql: `INSERT INTO match_participants
                      (id, match_id, player_id, team_key, stats_json)
                      VALUES (?, ?, ?, ?, ?)`,
                args: [participant.id, matchId, participant.playerId, participant.teamKey, JSON.stringify(participant.stats)]
            });
        }
        await db.batch(statements, "write");
        await writeAudit(db, req.user.id, "match", matchId, "created", { sport, publicCode });

        res.status(201).json({
            success: true,
            match: { id: matchId, code: publicCode, sport, status: initialStatus }
        });
    } catch (error) {
        console.error("Match creation error:", error.message);
        res.status(500).json({ success: false, error: "Could not create match and roster" });
    }
});

router.post("/matches/:code/submit", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const found = await db.execute({
            sql: `SELECT id, created_by_user_id, verifier_user_id, status
                  FROM matches WHERE public_code = ?`,
            args: [req.params.code]
        });
        if (!found.rows.length) return res.status(404).json({ success: false, error: "Match not found" });
        const match = found.rows[0];
        if (match.created_by_user_id !== req.user.id) {
            return res.status(403).json({ success: false, error: "Only the match creator can submit it" });
        }
        if (!['draft', 'provisional'].includes(match.status)) {
            return res.status(409).json({ success: false, error: "Match cannot be submitted in its current state" });
        }

        const resultJson = JSON.stringify(req.body.result || {});
        const status = req.body.markProvisional === true || !match.verifier_user_id
            ? "provisional"
            : "pending_verification";
        await db.execute({
            sql: `UPDATE matches SET result_json = ?, status = ?, completed_at = ? WHERE id = ?`,
            args: [resultJson, status, nowIso(), match.id]
        });
        await writeAudit(db, req.user.id, "match", match.id, "submitted", { status });
        res.json({ success: true, status });
    } catch (error) {
        console.error("Match submission error:", error.message);
        res.status(500).json({ success: false, error: "Could not submit match" });
    }
});

router.post("/matches/:code/verify", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const decision = req.body.decision;
        if (!["confirm", "dispute"].includes(decision)) {
            return res.status(400).json({ success: false, error: "Decision must be confirm or dispute" });
        }

        const found = await db.execute({
            sql: `SELECT id, created_by_user_id, verifier_user_id, status
                  FROM matches WHERE public_code = ?`,
            args: [req.params.code]
        });
        if (!found.rows.length) return res.status(404).json({ success: false, error: "Match not found" });
        const match = found.rows[0];
        if (match.verifier_user_id !== req.user.id || match.created_by_user_id === req.user.id) {
            return res.status(403).json({ success: false, error: "Only the designated opposing captain can verify this match" });
        }
        if (match.status !== "pending_verification") {
            return res.status(409).json({ success: false, error: "Match is not awaiting verification" });
        }

        const status = decision === "confirm" ? "verified" : "disputed";
        await db.batch([
            {
                sql: `INSERT INTO match_verifications (id, match_id, user_id, decision, note)
                      VALUES (?, ?, ?, ?, ?)`,
                args: [uid(), match.id, req.user.id, decision, String(req.body.note || "").slice(0, 300)]
            },
            {
                sql: `UPDATE matches SET status = ?, verified_at = ? WHERE id = ? AND status = 'pending_verification'`,
                args: [status, status === "verified" ? nowIso() : null, match.id]
            }
        ], "write");
        await writeAudit(db, req.user.id, "match", match.id, decision);
        res.json({ success: true, status });
    } catch (error) {
        if (/UNIQUE/i.test(String(error))) {
            return res.status(409).json({ success: false, error: "You have already responded to this match" });
        }
        console.error("Match verification error:", error.message);
        res.status(500).json({ success: false, error: "Could not verify match" });
    }
});

router.get("/matches/:code", async (req, res) => {
    try {
        const db = getDb(req);
        const found = await db.execute({
            sql: `SELECT public_code, sport, title, status, created_at, completed_at,
                         verified_at, result_json
                  FROM matches WHERE public_code = ?`,
            args: [req.params.code]
        });
        if (!found.rows.length) return res.status(404).json({ success: false, error: "Match not found" });

        const participants = await db.execute({
            sql: `SELECT p.public_id, p.display_name, mp.team_key, mp.stats_json
                  FROM match_participants mp
                  JOIN player_profiles p ON p.id = mp.player_id
                  JOIN matches m ON m.id = mp.match_id
                  WHERE m.public_code = ?`,
            args: [req.params.code]
        });
        const match = found.rows[0];
        res.json({
            success: true,
            match: {
                code: match.public_code,
                sport: match.sport,
                title: match.title,
                status: match.status,
                createdAt: match.created_at,
                completedAt: match.completed_at,
                verifiedAt: match.verified_at,
                result: match.result_json ? JSON.parse(match.result_json) : null
            },
            participants: participants.rows.map(player => ({
                publicId: player.public_id.startsWith("MAN-") ? null : player.public_id,
                displayName: player.display_name,
                isManual: player.public_id.startsWith("MAN-"),
                team: player.team_key,
                stats: JSON.parse(player.stats_json || "{}")
            }))
        });
    } catch (error) {
        console.error("Match lookup error:", error.message);
        res.status(500).json({ success: false, error: "Could not load match" });
    }
});

module.exports = router;
