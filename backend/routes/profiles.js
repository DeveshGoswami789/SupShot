const express = require("express");
const crypto = require("node:crypto");
const { OAuth2Client } = require("google-auth-library");
const router = express.Router();
const googleClient = new OAuth2Client();

const SESSION_DAYS = 14;
const SPORT_STATS = {
    cricket: ["runs", "balls", "fours", "sixes", "outs", "battingInnings", "wickets", "ballsBowled", "runsConceded", "catches", "runOuts", "overs", "maidens"],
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
    const isProduction = process.env.NODE_ENV === "production";

    const flags = [
        `ss_session=${encodeURIComponent(token)}`,
        "HttpOnly",
        isProduction ? "SameSite=None" : "SameSite=Lax",
        "Path=/",
        `Max-Age=${SESSION_DAYS * 86400}`
    ];

    if (isProduction || process.env.COOKIE_SECURE === "true") {
        flags.push("Secure");
    }

    res.setHeader("Set-Cookie", flags.join("; "));
}

function clearSessionCookie(res) {
    const isProduction = process.env.NODE_ENV === "production";

    const flags = [
        "ss_session=",
        "HttpOnly",
        isProduction ? "SameSite=None" : "SameSite=Lax",
        "Path=/",
        "Max-Age=0"
    ];

    if (isProduction || process.env.COOKIE_SECURE === "true") {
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
                sql: `SELECT u.id, u.email, u.username,
                 u.full_name AS fullName,
                 u.photo_url AS photoUrl,
                 u.profile_completed AS profileCompleted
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



async function expirePendingMatches(db) {
    const cutoff = new Date(Date.now() - 10 * 86400000).toISOString();
    const stale = await db.execute({
        sql: `SELECT id, public_code FROM matches
              WHERE status = 'pending_verification'
                AND completed_at IS NOT NULL AND completed_at <= ?`,
        args: [cutoff]
    });

    for (const match of stale.rows) {
        const pendingPlayers = await db.execute({
            sql: `SELECT p.id AS player_id, p.owner_user_id
                  FROM match_participants mp
                  JOIN player_profiles p ON p.id = mp.player_id
                  LEFT JOIN match_player_verifications v
                    ON v.match_id = mp.match_id AND v.player_id = p.id
                  WHERE mp.match_id = ? AND p.owner_user_id IS NOT NULL
                    AND v.id IS NULL`,
            args: [match.id]
        });

        for (const player of pendingPlayers.rows) {
            await db.execute({
                sql: `INSERT OR IGNORE INTO match_player_verifications
                      (id, match_id, player_id, user_id, decision, note)
                      VALUES (?, ?, ?, ?, 'dispute', ?)`,
                args: [uid(), match.id, player.player_id, player.owner_user_id,
                    'No response within 10 days; this stats request expired.']
            });
        }

        const status = await finalizeMatchIfReady(db, match.id);
        await writeAudit(db, null, 'match', match.id, 'player_approval_expired', {
            publicCode: match.public_code,
            expiredPlayerCount: pendingPlayers.rows.length,
            finalStatus: status
        });
    }
}

async function finalizeMatchIfReady(db, matchId) {
    const matchResult = await db.execute({
        sql: `SELECT id, status FROM matches WHERE id = ?`,
        args: [matchId]
    });
    if (!matchResult.rows.length || matchResult.rows[0].status !== 'pending_verification') {
        return matchResult.rows[0]?.status || 'pending_verification';
    }

    const missing = await db.execute({
        sql: `SELECT p.id
              FROM match_participants mp
              JOIN player_profiles p ON p.id = mp.player_id
              LEFT JOIN match_player_verifications v
                ON v.match_id = mp.match_id AND v.player_id = p.id
              WHERE mp.match_id = ? AND p.owner_user_id IS NOT NULL
                AND v.id IS NULL`,
        args: [matchId]
    });
    if (missing.rows.length) return 'pending_verification';

    const approvals = await db.execute({
        sql: `SELECT COUNT(*) AS approved_count
              FROM match_participants mp
              JOIN player_profiles p ON p.id = mp.player_id
              JOIN match_player_verifications v
                ON v.match_id = mp.match_id AND v.player_id = p.id
              WHERE mp.match_id = ? AND p.owner_user_id IS NOT NULL
                AND v.decision = 'confirm'`,
        args: [matchId]
    });
    const ownedPlayers = await db.execute({
        sql: `SELECT COUNT(*) AS owned_count
              FROM match_participants mp
              JOIN player_profiles p ON p.id = mp.player_id
              WHERE mp.match_id = ? AND p.owner_user_id IS NOT NULL`,
        args: [matchId]
    });

    // A decline only blocks that player's own stats. Other players who accepted
    // still receive their stats once every required player has responded.
    const hasApprovedStats = Number(approvals.rows[0]?.approved_count || 0) > 0;
    const hasOwnedPlayers = Number(ownedPlayers.rows[0]?.owned_count || 0) > 0;
    const finalStatus = hasApprovedStats || !hasOwnedPlayers ? 'verified' : 'disputed';

    await db.execute({
        sql: `UPDATE matches SET status = ?, verified_at = ?
              WHERE id = ? AND status = 'pending_verification'`,
        args: [finalStatus, finalStatus === 'verified' ? nowIso() : null, matchId]
    });
    return finalStatus;
}

// Login or register using a verified Google ID token.
router.post("/auth/google", async (req, res) => {
    try {
        const db = getDb(req);
        const credential = String(req.body.credential || "");
        const clientId = process.env.GOOGLE_CLIENT_ID;

        if (!clientId) {
            return res.status(503).json({
                success: false,
                error: "Google login is not configured"
            });
        }

        if (!credential || credential.length > 10000) {
            return res.status(400).json({
                success: false,
                error: "Google credential is missing or invalid"
            });
        }

        // Verify the token with Google's public keys and our client ID.
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: clientId
        });

        const payload = ticket.getPayload();

        if (
            !payload ||
            !payload.sub ||
            !payload.email ||
            payload.email_verified !== true
        ) {
            return res.status(401).json({
                success: false,
                error: "Google account email could not be verified"
            });
        }

        const googleSub = payload.sub;
        const email = payload.email.trim().toLowerCase();
        const fullName = String(payload.name || email.split("@")[0]).slice(0, 100);
        const photoUrl = payload.picture || null;

        // First check whether this Google account already exists.
        const existingGoogle = await db.execute({
            sql: `SELECT id, email, username, full_name, photo_url,
                         profile_completed
                  FROM users WHERE google_sub = ? LIMIT 1`,
            args: [googleSub]
        });

        let user;

        if (existingGoogle.rows.length) {
            user = existingGoogle.rows[0];

            // Refresh Google details until the user completes their profile.
            if (!Number(user.profile_completed)) {
                await db.execute({
                    sql: `UPDATE users
                          SET full_name = ?, photo_url = ?
                          WHERE id = ?`,
                    args: [fullName, photoUrl, user.id]
                });

                user.full_name = fullName;
                user.photo_url = photoUrl;
            }
        } else {
            // Never silently connect Google to an existing password account.
            const existingEmail = await db.execute({
                sql: "SELECT id FROM users WHERE email = ? COLLATE NOCASE LIMIT 1",
                args: [email]
            });

            if (existingEmail.rows.length) {
                return res.status(409).json({
                    success: false,
                    error: "An account already uses this email. Sign in using its existing login method first."
                });
            }

            const userId = uid();
            const username = `google_${randomCode(6).toLowerCase()}`;

            // This placeholder is deliberately not a valid password hash.
            // Google-only accounts cannot use password login.
            const unusablePassword = `google_oauth_only$${randomCode(32)}`;

            await db.execute({
                sql: `INSERT INTO users
                      (id, email, username, password_hash, google_sub,
                       full_name, photo_url, profile_completed)
                      VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
                args: [
                    userId,
                    email,
                    username,
                    unusablePassword,
                    googleSub,
                    fullName,
                    photoUrl
                ]
            });

            user = {
                id: userId,
                email,
                username,
                full_name: fullName,
                photo_url: photoUrl,
                profile_completed: 0
            };
        }

        // Create the same secure session used by normal login.
        const token = randomCode(32);

        await db.execute({
            sql: `INSERT INTO sessions
                  (id, user_id, token_hash, expires_at)
                  VALUES (?, ?, ?, ?)`,
            args: [
                uid(),
                user.id,
                sha256(token),
                futureDate(SESSION_DAYS)
            ]
        });

        setSessionCookie(res, token);

        res.json({
            success: true,
            user: {
                id: user.id,
                email: user.email,
                username: user.username,
                fullName: user.full_name,
                photoUrl: user.photo_url,
                profileCompleted: Boolean(user.profile_completed)
            }
        });
    } catch (error) {
        console.error("Google login error:", error.message);

        res.status(401).json({
            success: false,
            error: "Google sign-in could not be completed"
        });
    }
});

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
            sql: `SELECT p.id, p.public_id, p.display_name,
             p.is_claimed, p.created_at,
             u.photo_url AS photo_url
      FROM player_profiles p
      LEFT JOIN users u ON u.id = p.owner_user_id
      WHERE p.owner_user_id = ?`,
            args: [req.user.id]
        });
        res.json({ success: true, user: req.user, players: result.rows });
    } catch (error) {
        console.error("Profile lookup error:", error.message);
        res.status(500).json({ success: false, error: "Could not load account" });
    }
});
// Complete the Google account profile.
router.post("/profile/complete", requireAuth, async (req, res) => {
    try {
        const fullName = String(req.body.fullName || "").trim();

        if (!validDisplayName(fullName)) {
            return res.status(400).json({
                success: false,
                error: "Name must be 2–40 characters"
            });
        }

        await getDb(req).execute({
            sql: `UPDATE users
                  SET full_name = ?, profile_completed = 1
                  WHERE id = ?`,
            args: [fullName, req.user.id]
        });

        res.json({
            success: true,
            message: "Profile completed"
        });
    } catch (error) {
        console.error("Profile completion error:", error.message);
        res.status(500).json({
            success: false,
            error: "Could not complete profile"
        });
    }
});

// Check whether a Player ID is available.
router.get("/players/check/:publicId", requireAuth, async (req, res) => {
    try {
        const publicId = String(req.params.publicId || "").trim();

        if (!/^[a-zA-Z0-9_-]{3,20}$/.test(publicId)) {
            return res.status(400).json({
                success: false,
                error: "Player ID must be 3–20 characters"
            });
        }

        const result = await getDb(req).execute({
            sql: `SELECT id FROM player_profiles
                  WHERE public_id = ? COLLATE NOCASE
                  LIMIT 1`,
            args: [publicId]
        });

        res.json({
            success: true,
            available: result.rows.length === 0
        });
    } catch (error) {
        console.error("Player ID check error:", error.message);
        res.status(500).json({
            success: false,
            error: "Could not check Player ID"
        });
    }
});


router.post("/players", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);

        if (!req.user.profileCompleted) {
            return res.status(403).json({
                success: false,
                error: "Complete your account profile first"
            });
        }

        const displayName = String(req.body.displayName || "").trim();
        const publicId = String(req.body.publicId || "").trim().toUpperCase();

        if (!validDisplayName(displayName)) {
            return res.status(400).json({
                success: false,
                error: "Player name must be 2–40 characters"
            });
        }

        if (!/^[A-Z0-9_-]{3,20}$/.test(publicId)) {
            return res.status(400).json({
                success: false,
                error: "Player ID must be 3–20 letters, numbers, underscores or hyphens"
            });
        }

        const existing = await db.execute({
            sql: `SELECT id FROM player_profiles
                  WHERE public_id = ? COLLATE NOCASE LIMIT 1`,
            args: [publicId]
        });

        if (existing.rows.length) {
            return res.status(409).json({
                success: false,
                error: "Player ID already used"
            });
        }

        const id = uid();

        await db.execute({
            sql: `INSERT INTO player_profiles
                  (id, public_id, display_name, owner_user_id,
                   is_claimed, created_by_user_id)
                  VALUES (?, ?, ?, ?, 1, ?)`,
            args: [id, publicId, displayName, req.user.id, req.user.id]
        });

        await writeAudit(db, req.user.id, "player", id, "created");

        res.status(201).json({
            success: true,
            player: {
                id,
                publicId,
                displayName,
                isClaimed: true
            }
        });

    } catch (error) {
        if (/UNIQUE/i.test(String(error))) {
            return res.status(409).json({
                success: false,
                error: "Player ID already used"
            });
        }

        console.error("Player creation error:", error.message);
        res.status(500).json({
            success: false,
            error: "Could not create player profile"
        });
    }
});

// A guest player can be added to a match before they create an account.
router.post("/players/guest", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const displayName = String(req.body.displayName || "").trim();
        if (!validDisplayName(displayName)) {
            return res.status(400).json({ success: false, error: "Player name must be 2–40 characters" });
        }

        const id = uid();
        const publicId = `SS-${randomCode(6)}`;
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

// Remove a player from the logged-in user's account without deleting history.
router.delete("/players/:publicId", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const publicId = String(req.params.publicId || "").trim();

        const found = await db.execute({
            sql: `SELECT id FROM player_profiles
                  WHERE public_id = ? COLLATE NOCASE
                    AND owner_user_id = ?
                  LIMIT 1`,
            args: [publicId, req.user.id]
        });

        if (!found.rows.length) {
            return res.status(404).json({
                success: false,
                error: "Player not found in your account"
            });
        }

        const playerId = found.rows[0].id;

        // Unlinking a profile must not silently turn its outstanding account
        // approvals into guest-player auto-approvals.
        const pendingMatches = await db.execute({
            sql: `SELECT m.id AS match_id
                  FROM match_participants mp
                  JOIN matches m ON m.id = mp.match_id
                  LEFT JOIN match_player_verifications v
                    ON v.match_id = mp.match_id AND v.player_id = mp.player_id
                  WHERE mp.player_id = ? AND m.status = 'pending_verification'
                    AND v.id IS NULL`,
            args: [playerId]
        });
        for (const pending of pendingMatches.rows) {
            await db.execute({
                sql: `INSERT OR IGNORE INTO match_player_verifications
                      (id, match_id, player_id, user_id, decision, note)
                      VALUES (?, ?, ?, ?, 'dispute', ?)`,
                args: [uid(), pending.match_id, playerId, req.user.id,
                    'Player profile was unlinked before this stats request was answered.']
            });
            await finalizeMatchIfReady(db, pending.match_id);
        }

        await db.execute({
            sql: `UPDATE player_profiles
                  SET owner_user_id = NULL, is_claimed = 0
                  WHERE id = ? AND owner_user_id = ?`,
            args: [playerId, req.user.id]
        });

        await writeAudit(
            db,
            req.user.id,
            "player",
            playerId,
            "unlinked"
        );

        res.json({
            success: true,
            message: "Player removed from your account"
        });

    } catch (error) {
        console.error("Player removal error:", error.message);
        res.status(500).json({
            success: false,
            error: "Could not remove player"
        });
    }
});

router.get("/players/:publicId", async (req, res) => {
    try {
        const db = getDb(req);
        await expirePendingMatches(db);

        const found = await db.execute({
            sql: `SELECT p.id, p.public_id, p.display_name,
                        p.is_claimed, p.created_at,
                        u.username AS username,
                        u.photo_url AS photo_url
                 FROM player_profiles p
                 LEFT JOIN users u ON u.id = p.owner_user_id
                 WHERE p.public_id = ? COLLATE NOCASE`,
            args: [req.params.publicId]
        });

        if (!found.rows.length) {
            return res.status(404).json({
                success: false,
                error: "Player not found"
            });
        }

        const player = found.rows[0];

        const matchRows = await db.execute({
            sql: `SELECT m.public_code, m.sport, m.title, m.status,
                         m.completed_at, mp.team_key, mp.stats_json,
                         v.decision AS player_decision, p.owner_user_id
                  FROM match_participants mp
                  JOIN matches m ON m.id = mp.match_id
                  JOIN player_profiles p ON p.id = mp.player_id
                  LEFT JOIN match_player_verifications v
                    ON v.match_id = mp.match_id AND v.player_id = p.id
                  WHERE mp.player_id = ?
                    AND m.status IN ('pending_verification','verified')
                  ORDER BY m.created_at DESC`,
            args: [player.id]
        });

        const careerStats = {};

        for (const row of matchRows.rows) {
            const playerApproved = row.player_decision === "confirm" ||
                (!row.owner_user_id && !row.player_decision);
            if (row.status === "disputed" || !playerApproved) continue;

            if (!careerStats[row.sport]) {
                careerStats[row.sport] = { matches: 0 };
            }

            careerStats[row.sport].matches += 1;

            const stats = JSON.parse(row.stats_json || "{}");
            // Older saved cricket records predate these dedicated fields.
            if (row.sport === "cricket") {
                if (typeof stats.outs !== "number" || typeof stats.runsConceded !== "number") {
                    careerStats.cricket.legacyStatsIncomplete = true;
                }
                if (typeof stats.ballsBowled !== "number" && typeof stats.overs === "number") {
                    stats.ballsBowled = Math.round(stats.overs * 6);
                }
                if (typeof stats.battingInnings !== "number") {
                    stats.battingInnings = (Number(stats.balls || 0) > 0 || Number(stats.runs || 0) > 0) ? 1 : 0;
                }
            }

            for (const [key, value] of Object.entries(stats)) {
                if (typeof value === "number") {
                    careerStats[row.sport][key] =
                        (careerStats[row.sport][key] || 0) + value;
                }
            }
        }

        res.json({
            success: true,
            player: {
                id: player.id,
                publicId: player.public_id,
                displayName: player.display_name,
                username: player.username || null,
                photoUrl: player.photo_url || null,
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
                stats: row.status !== "disputed" &&
                    (row.player_decision === "confirm" ||
                     (!row.owner_user_id && !row.player_decision))
                    ? JSON.parse(row.stats_json || "{}")
                    : {}
            }))
        });

    } catch (error) {
        console.error("Public player lookup error:", error.message);
        res.status(500).json({
            success: false,
            error: "Could not load player profile"
        });
    }
});


// ===== Server-side cricket telemetry =====

router.post("/telemetry/start", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const sessionId = uid();

        await db.execute({
            sql: `INSERT INTO match_telemetry_sessions
                  (id, user_id, sport, status)
                  VALUES (?, ?, 'cricket', 'open')`,
            args: [sessionId, req.user.id]
        });

        res.status(201).json({
            success: true,
            sessionId
        });
    } catch (error) {
        console.error("Telemetry start error:", error.message);
        res.status(500).json({
            success: false,
            error: "Could not start match tracking"
        });
    }
});

router.post("/telemetry/:sessionId/event", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const sessionId = String(req.params.sessionId || "");
        const sequenceNo = Number(req.body.sequenceNo);
        const eventType = String(req.body.eventType || "");
        const deliveryRef = req.body.deliveryRef
            ? String(req.body.deliveryRef).slice(0, 100)
            : null;

        if (
            !Number.isSafeInteger(sequenceNo) ||
            sequenceNo < 1 ||
            !["delivery", "undo", "redo", "end"].includes(eventType) ||
            (["delivery", "undo", "redo"].includes(eventType) &&
                (!deliveryRef || deliveryRef.length < 8))
        ) {
            return res.status(400).json({
                success: false,
                error: "Invalid telemetry event"
            });
        }

        const session = await db.execute({
            sql: `SELECT id, status
                  FROM match_telemetry_sessions
                  WHERE id = ? AND user_id = ?`,
            args: [sessionId, req.user.id]
        });

        if (!session.rows.length) {
            return res.status(404).json({
                success: false,
                error: "Tracking session not found"
            });
        }

        if (session.rows[0].status !== "open") {
            return res.status(409).json({
                success: false,
                error: "Tracking session is already closed"
            });
        }

        const expected = await db.execute({
            sql: `SELECT COALESCE(MAX(sequence_no), 0) + 1 AS next_sequence
                  FROM match_telemetry_events WHERE session_id = ?`,
            args: [sessionId]
        });
        if (sequenceNo !== Number(expected.rows[0].next_sequence)) {
            return res.status(409).json({
                success: false,
                error: "Telemetry events must arrive in sequence. Please retry the match save."
            });
        }

        await db.execute({
            sql: `INSERT INTO match_telemetry_events
                  (id, session_id, sequence_no, event_type, delivery_ref)
                  VALUES (?, ?, ?, ?, ?)`,
            args: [uid(), sessionId, sequenceNo, eventType, deliveryRef]
        });

        if (eventType === "end") {
            await db.execute({
                sql: `UPDATE match_telemetry_sessions
                      SET status = 'closed', closed_at = ?
                      WHERE id = ? AND user_id = ? AND status = 'open'`,
                args: [nowIso(), sessionId, req.user.id]
            });
        }

        res.json({ success: true, received: true, sequenceNo });
    } catch (error) {
        if (/UNIQUE/i.test(String(error))) {
            return res.status(409).json({
                success: false,
                error: "This telemetry event was already received"
            });
        }

        console.error("Telemetry event error:", error.message);
        res.status(500).json({
            success: false,
            error: "Could not record match event"
        });
    }
});

router.post("/matches", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        const sport = String(req.body.sport || "");
        const title = String(req.body.title || "Friendly match").trim().slice(0, 80) || "Friendly match";
        const participants = req.body.participants;

        if (!SPORT_STATS[sport]) {
            return res.status(400).json({ success: false, error: "Unsupported sport" });
        }
        const minimumParticipants = sport === "cricket" ? 0 : 2;
        if (!Array.isArray(participants) || participants.length < minimumParticipants || participants.length > 60) {
            return res.status(400).json({
                success: false,
                error: sport === "cricket"
                    ? "A cricket match can include zero or more registered SupShot players"
                    : "A match needs 2–60 participants"
            });
        }

        const seenPlayers = new Set();
        const cleanedParticipants = [];

        for (const participant of participants) {
            if (!participant || !validDisplayName(String(participant.teamKey || ""))) {
                return res.status(400).json({ success: false, error: "Each participant needs a valid team" });
            }

            const suppliedPublicId = typeof participant.playerPublicId === "string"
                ? participant.playerPublicId.trim()
                : "";
            const suppliedPlayerId = typeof participant.playerId === "string"
                ? participant.playerId.trim()
                : "";

            let profile = null;
            if (suppliedPublicId) {
                const byPublicId = await db.execute({
                    sql: `SELECT id, public_id, owner_user_id
                          FROM player_profiles
                          WHERE public_id = ? COLLATE NOCASE LIMIT 1`,
                    args: [suppliedPublicId]
                });
                if (byPublicId.rows.length) profile = byPublicId.rows[0];
            }
            if (suppliedPlayerId) {
                const byInternalId = await db.execute({
                    sql: `SELECT id, public_id, owner_user_id
                          FROM player_profiles WHERE id = ? LIMIT 1`,
                    args: [suppliedPlayerId]
                });
                if (!byInternalId.rows.length) {
                    return res.status(400).json({ success: false, error: "Unknown player in match roster" });
                }
                if (profile && profile.id !== byInternalId.rows[0].id) {
                    return res.status(400).json({ success: false, error: "Player ID does not match the selected profile" });
                }
                profile = byInternalId.rows[0];
            }

            if (!profile) {
                return res.status(400).json({
                    success: false,
                    error: suppliedPublicId ? "Unknown registered player" : "A registered player ID is required"
                });
            }

            if (sport === "cricket" && (!suppliedPublicId || !profile.owner_user_id)) {
                return res.status(400).json({
                    success: false,
                    error: "Cricket stats can only be sent to a SupShot player profile linked to an account"
                });
            }

            if (seenPlayers.has(profile.id)) {
                return res.status(400).json({ success: false, error: "A player cannot appear twice in the same match" });
            }
            seenPlayers.add(profile.id);

            cleanedParticipants.push({
                id: uid(),
                playerId: profile.id,
                teamKey: String(participant.teamKey).trim(),
                stats: cleanStats(sport, participant.stats || {})
            });
        }

        const matchId = uid();
        const publicCode = `M-${randomCode(6)}`;
        const statements = [{
            sql: `INSERT INTO matches
                  (id, public_code, sport, title, created_by_user_id, status)
                  VALUES (?, ?, ?, ?, ?, 'draft')`,
            args: [matchId, publicCode, sport, title, req.user.id]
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
            match: { id: matchId, code: publicCode, sport, status: "draft" }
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
            sql: `SELECT id, sport, created_by_user_id, status
                  FROM matches WHERE public_code = ?`,
            args: [req.params.code]
        });
        if (!found.rows.length) {
            return res.status(404).json({ success: false, error: "Match not found" });
        }

        const match = found.rows[0];
        if (match.created_by_user_id !== req.user.id) {
            return res.status(403).json({ success: false, error: "Only the match creator can submit it" });
        }
        if (!["draft", "provisional"].includes(match.status)) {
            if (["pending_verification", "verified", "disputed"].includes(match.status)) {
                return res.json({
                    success: true,
                    status: match.status,
                    accepted: match.status !== "disputed",
                    alreadySubmitted: true,
                    reason: match.status === "disputed" ? "This match was saved but its statistics did not pass automatic checks." : undefined
                });
            }
            return res.status(409).json({ success: false, error: "Match cannot be submitted in its current state" });
        }

        // Cricket match telemetry is checked on the server. Client timestamps and
        // client-calculated averages are never accepted as evidence.
        if (match.sport === "cricket") {
            const telemetrySessionId = String(req.body.telemetrySessionId || "");
            if (!telemetrySessionId) {
                return res.status(400).json({
                    success: false,
                    error: "This cricket match has no tracking session. Start a new match while signed in, then save it."
                });
            }

            const sessionResult = await db.execute({
                sql: `SELECT id, status FROM match_telemetry_sessions
                      WHERE id = ? AND user_id = ?`,
                args: [telemetrySessionId, req.user.id]
            });
            if (!sessionResult.rows.length) {
                return res.status(403).json({ success: false, error: "Tracking session does not belong to this account" });
            }
            if (sessionResult.rows[0].status !== "closed") {
                return res.status(409).json({
                    success: false,
                    error: "Match tracking has not been closed yet. Finish the match and retry."
                });
            }

            const alreadyClaimed = await db.execute({
                sql: `SELECT match_id FROM match_telemetry_claims
                      WHERE session_id = ? OR match_id = ? LIMIT 1`,
                args: [telemetrySessionId, match.id]
            });
            if (alreadyClaimed.rows.length) {
                return res.status(409).json({
                    success: false,
                    error: "This tracking session has already been used"
                });
            }

            const eventResult = await db.execute({
                sql: `SELECT sequence_no, event_type, delivery_ref, received_at
                      FROM match_telemetry_events
                      WHERE session_id = ? ORDER BY sequence_no ASC`,
                args: [telemetrySessionId]
            });

            // Rebuild the effective delivery timeline. Undo removes the latest
            // active delivery; redo restores that delivery at the server receive time.
            const active = [];
            const redoStack = [];
            let ended = false;
            let malformed = false;

            for (const event of eventResult.rows) {
                if (ended) { malformed = true; break; }

                if (event.event_type === "delivery") {
                    if (!event.delivery_ref || active.some(item => item.ref === event.delivery_ref)) {
                        malformed = true;
                        break;
                    }
                    active.push({ ref: event.delivery_ref, at: Date.parse(event.received_at) });
                    redoStack.length = 0;
                } else if (event.event_type === "undo") {
                    const last = active[active.length - 1];
                    if (!last || last.ref !== event.delivery_ref) {
                        malformed = true;
                        break;
                    }
                    active.pop();
                    redoStack.push(event.delivery_ref);
                } else if (event.event_type === "redo") {
                    const expectedRef = redoStack.pop();
                    if (!expectedRef || expectedRef !== event.delivery_ref) {
                        malformed = true;
                        break;
                    }
                    active.push({ ref: event.delivery_ref, at: Date.parse(event.received_at) });
                } else if (event.event_type === "end") {
                    ended = true;
                }
            }

            if (!ended || malformed || active.length < 2 ||
                active.some(item => !Number.isFinite(item.at))) {
                await db.execute({
                    sql: `UPDATE match_telemetry_sessions
                          SET status = 'invalid', invalid_reason = ?
                          WHERE id = ?`,
                    args: [
                        !ended ? "Tracking session did not end" :
                        malformed ? "Invalid delivery/undo/redo event sequence" :
                        "Not enough effective deliveries to verify match timing",
                        telemetrySessionId
                    ]
                });
                await db.execute({
                    sql: `UPDATE matches SET status = 'disputed', result_json = NULL,
                          completed_at = ?, verified_at = NULL WHERE id = ?`,
                    args: [nowIso(), match.id]
                });
                await writeAudit(db, req.user.id, "match", match.id, "telemetry_rejected", {
                    reason: "Invalid or incomplete cricket telemetry"
                });
                return res.json({
                    success: true,
                    status: "disputed",
                    accepted: false,
                    reason: "Match timing could not be verified. No statistics will be saved."
                });
            }

            const gaps = [];
            for (let i = 1; i < active.length; i++) {
                gaps.push(active[i].at - active[i - 1].at);
            }
            const averageGapMs = gaps.reduce((sum, value) => sum + value, 0) / gaps.length;

            if (averageGapMs < 10000) {
                await db.execute({
                    sql: `UPDATE match_telemetry_sessions
                          SET status = 'invalid', invalid_reason = ?
                          WHERE id = ?`,
                    args: ["Average delivery interval was below 10 seconds", telemetrySessionId]
                });
                await db.execute({
                    sql: `UPDATE matches SET status = 'disputed', result_json = NULL,
                          completed_at = ?, verified_at = NULL WHERE id = ?`,
                    args: [nowIso(), match.id]
                });
                await writeAudit(db, req.user.id, "match", match.id, "telemetry_rejected", {
                    reason: "Average delivery interval below threshold"
                });
                return res.json({
                    success: true,
                    status: "disputed",
                    accepted: false,
                    reason: "Match timing did not pass the automatic check. No statistics will be saved."
                });
            }

            // Claim the session exactly once, after it has passed validation.
            await db.execute({
                sql: `INSERT INTO match_telemetry_claims (session_id, match_id)
                      VALUES (?, ?)`,
                args: [telemetrySessionId, match.id]
            });
        }

        const resultJson = JSON.stringify(req.body.result || {});
        const requiredApprovals = await db.execute({
            sql: `SELECT COUNT(*) AS total
                  FROM match_participants mp
                  JOIN player_profiles p ON p.id = mp.player_id
                  WHERE mp.match_id = ? AND p.owner_user_id IS NOT NULL`,
            args: [match.id]
        });
        const needsPlayerApproval = Number(requiredApprovals.rows[0]?.total || 0) > 0;
        const status = needsPlayerApproval ? "pending_verification" : "verified";

        await db.execute({
            sql: `UPDATE matches SET result_json = ?, status = ?, completed_at = ?, verified_at = ?
                  WHERE id = ?`,
            args: [resultJson, status, nowIso(), status === "verified" ? nowIso() : null, match.id]
        });
        await writeAudit(db, req.user.id, "match", match.id, "submitted", { status });
        res.json({ success: true, status });
    } catch (error) {
        if (/UNIQUE/i.test(String(error))) {
            return res.status(409).json({
                success: false,
                error: "This tracking session or match has already been submitted"
            });
        }
        console.error("Match submission error:", error.message);
        res.status(500).json({ success: false, error: "Could not submit match" });
    }
});

// Each account-owned player receives a request for their own statistics.
router.get("/matches/inbox", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        await expirePendingMatches(db);
        const pendingRows = await db.execute({
            sql: "SELECT id FROM matches WHERE status = 'pending_verification'",
            args: []
        });
        for (const pending of pendingRows.rows) {
            await finalizeMatchIfReady(db, pending.id);
        }
        const found = await db.execute({
            sql: `SELECT DISTINCT m.id, m.public_code, m.sport, m.title, m.status,
                         m.created_at, m.completed_at, m.result_json
                  FROM matches m
                  JOIN match_participants mp ON mp.match_id = m.id
                  JOIN player_profiles p ON p.id = mp.player_id
                  LEFT JOIN match_player_verifications v
                    ON v.match_id = mp.match_id AND v.player_id = p.id
                  WHERE m.status = 'pending_verification'
                    AND p.owner_user_id = ? AND v.id IS NULL
                  ORDER BY m.completed_at DESC`,
            args: [req.user.id]
        });

        const matches = [];
        for (const row of found.rows) {
            const participants = await db.execute({
                sql: `SELECT p.id AS player_id, p.public_id, p.display_name,
                             p.owner_user_id, u.username, u.photo_url,
                             mp.team_key, mp.stats_json,
                             v.decision AS player_decision
                      FROM match_participants mp
                      JOIN player_profiles p ON p.id = mp.player_id
                      LEFT JOIN users u ON u.id = p.owner_user_id
                      LEFT JOIN match_player_verifications v
                        ON v.match_id = mp.match_id AND v.player_id = p.id
                      WHERE mp.match_id = ? ORDER BY mp.created_at`,
                args: [row.id]
            });
            matches.push({
                code: row.public_code,
                sport: row.sport,
                title: row.title,
                status: row.status,
                createdAt: row.created_at,
                completedAt: row.completed_at,
                result: row.result_json ? JSON.parse(row.result_json) : null,
                participants: participants.rows.map(player => ({
                    playerId: player.player_id,
                    publicId: player.public_id,
                    displayName: player.display_name,
                    username: player.username || null,
                    photoUrl: player.photo_url || null,
                    team: player.team_key,
                    stats: player.owner_user_id === req.user.id
                        ? JSON.parse(player.stats_json || "{}")
                        : {},
                    isMine: player.owner_user_id === req.user.id,
                    requiresApproval: Boolean(player.owner_user_id),
                    playerDecision: player.player_decision || null
                }))
            });
        }
        res.json({ success: true, matches });
    } catch (error) {
        console.error("Match inbox error:", error.message);
        res.status(500).json({ success: false, error: "Could not load player-stat requests" });
    }
});

// Private match history for the signed-in account.
router.get("/matches/mine", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        await expirePendingMatches(db);
        const result = await db.execute({
            sql: `SELECT DISTINCT m.public_code, m.sport, m.title, m.status,
                         m.created_at, m.completed_at, m.verified_at
                  FROM matches m
                  LEFT JOIN match_participants mp ON mp.match_id = m.id
                  LEFT JOIN player_profiles p ON p.id = mp.player_id
                  WHERE m.created_by_user_id = ? OR p.owner_user_id = ?
                  ORDER BY m.created_at DESC LIMIT 100`,
            args: [req.user.id, req.user.id]
        });
        res.json({ success: true, matches: result.rows });
    } catch (error) {
        console.error("My matches error:", error.message);
        res.status(500).json({ success: false, error: "Could not load match history" });
    }
});

router.post("/matches/:code/player-verify", requireAuth, async (req, res) => {
    try {
        const db = getDb(req);
        await expirePendingMatches(db);
        const decision = req.body.decision;
        const playerId = String(req.body.playerId || "");
        if (!["confirm", "dispute"].includes(decision)) {
            return res.status(400).json({ success: false, error: "Decision must be confirm or dispute" });
        }
        const matchResult = await db.execute({
            sql: `SELECT id, status FROM matches WHERE public_code = ?`,
            args: [req.params.code]
        });
        if (!matchResult.rows.length) return res.status(404).json({ success: false, error: "Match not found" });
        const match = matchResult.rows[0];
        if (match.status !== "pending_verification") {
            return res.status(409).json({ success: false, error: "This match is no longer awaiting verification" });
        }
        const owned = await db.execute({
            sql: `SELECT p.id FROM match_participants mp
                  JOIN player_profiles p ON p.id = mp.player_id
                  WHERE mp.match_id = ? AND p.id = ? AND p.owner_user_id = ?`,
            args: [match.id, playerId, req.user.id]
        });
        if (!owned.rows.length) {
            return res.status(403).json({ success: false, error: "You can only verify statistics for your own player profile" });
        }
        const priorDecision = await db.execute({
            sql: `SELECT id FROM match_player_verifications
                  WHERE match_id = ? AND player_id = ? LIMIT 1`,
            args: [match.id, playerId]
        });
        if (priorDecision.rows.length) {
            return res.status(409).json({ success: false, error: "You have already responded for this player" });
        }
        await db.execute({
            sql: `INSERT INTO match_player_verifications
                  (id, match_id, player_id, user_id, decision, note)
                  VALUES (?, ?, ?, ?, ?, ?)`,
            args: [uid(), match.id, playerId, req.user.id, decision, String(req.body.note || "").slice(0, 300)]
        });
        const status = await finalizeMatchIfReady(db, match.id);
        await writeAudit(db, req.user.id, "match", match.id, `player_${decision}`, { playerId });
        res.json({ success: true, status });
    } catch (error) {
        if (/UNIQUE/i.test(String(error))) {
            return res.status(409).json({ success: false, error: "You have already responded for this player" });
        }
        console.error("Player match verification error:", error.message);
        res.status(500).json({ success: false, error: "Could not verify player statistics" });
    }
});

router.get("/matches/:code", async (req, res) => {
    try {
        const db = getDb(req);
        await expirePendingMatches(db);
        const found = await db.execute({
            sql: `SELECT public_code, sport, title, status, created_at, completed_at,
                         verified_at, result_json
                  FROM matches WHERE public_code = ?`,
            args: [req.params.code]
        });
        if (!found.rows.length) return res.status(404).json({ success: false, error: "Match not found" });

        const participants = await db.execute({
            sql: `SELECT p.public_id, p.display_name, p.owner_user_id,
                         mp.team_key, mp.stats_json, v.decision AS player_decision
                  FROM match_participants mp
                  JOIN player_profiles p ON p.id = mp.player_id
                  JOIN matches m ON m.id = mp.match_id
                  LEFT JOIN match_player_verifications v
                    ON v.match_id = mp.match_id AND v.player_id = p.id
                  WHERE m.public_code = ?`,
            args: [req.params.code]
        });
        const match = found.rows[0];
        if (match.status === "disputed") {
            return res.status(404).json({ success: false, error: "Match is not available publicly" });
        }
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
                publicId: player.public_id,
                displayName: player.display_name,
                team: player.team_key,
                stats: match.status !== "disputed" &&
                    (player.player_decision === "confirm" ||
                     (!player.owner_user_id && !player.player_decision))
                    ? JSON.parse(player.stats_json || "{}")
                    : {}
            }))
        });
    } catch (error) {
        console.error("Match lookup error:", error.message);
        res.status(500).json({ success: false, error: "Could not load match" });
    }
});

module.exports = router;
