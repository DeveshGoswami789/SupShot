const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const { createClient } = require("@libsql/client/web");
require("dotenv").config();

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Existing API routes + the new account/player-profile API.
const healthRoutes = require("./routes/health");
const testRoutes = require("./routes/test");
const profileRoutes = require("./routes/profiles");

app.disable("x-powered-by");

app.use(cors({
    origin: [
        "https://sports-scorer.onrender.com",
        "http://localhost:5500",
        "http://127.0.0.1:5500"
    ],
    credentials: true
}));

app.use(express.json({ limit: "200kb" }));

// Shared database handle. Routes access it through req.app.locals.db.
app.locals.db = null;

async function connectDatabase() {
    if (!process.env.TURSO_DATABASE_URL || !process.env.TURSO_AUTH_TOKEN) {
        throw new Error("TURSO_DATABASE_URL or TURSO_AUTH_TOKEN is missing");
    }

    const db = createClient({
        url: process.env.TURSO_DATABASE_URL,
        authToken: process.env.TURSO_AUTH_TOKEN
    });

    await db.execute("PRAGMA foreign_keys = ON");
    await db.execute("SELECT 1");

    // Create the new account/profile tables without deleting existing data.
    const schemaPath = path.join(__dirname, "schema.sql");
    const schema = fs.readFileSync(schemaPath, "utf8");
    const statements = schema
        .split(";")
        .map(statement => statement.trim())
        .filter(Boolean);

    for (const statement of statements) {
        await db.execute(statement);
    }
    // Safely add Google account and profile fields to existing users.
    const userColumns = await db.execute("PRAGMA table_info(users)");
    const existingColumns = new Set(
        userColumns.rows.map(column => column.name)
    );

    const newColumns = [
        ["google_sub", "TEXT"],
        ["full_name", "TEXT"],
        ["photo_url", "TEXT"],
        ["profile_completed", "INTEGER NOT NULL DEFAULT 0"]
    ];

    for (const [name, definition] of newColumns) {
        if (!existingColumns.has(name)) {
            await db.execute(
                `ALTER TABLE users ADD COLUMN ${name} ${definition}`
            );
        }
    }

    await db.execute(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub
        ON users(google_sub)
        WHERE google_sub IS NOT NULL
    `);

    app.locals.db = db;
    console.log("Turso database connected successfully!");
    console.log("SupShot account/profile schema checked successfully!");
}

// Existing health and backend communication endpoints.
app.use("/api/health", healthRoutes);
app.use("/api/test", testRoutes);

// New User Account + Player Profile + Match Verification APIs.
app.use("/api", profileRoutes);

// Keep the existing frontend path unchanged.
app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "..", "index.html"));
});

// Keep existing public assets path unchanged.
app.use(
    "/public",
    express.static(path.join(__dirname, "..", "public"))
);

// Existing SEO files.
app.get("/robots.txt", (req, res) => {
    res.sendFile(path.join(__dirname, "..", "robots.txt"));
});

app.get("/sitemap.xml", (req, res) => {
    res.sendFile(path.join(__dirname, "..", "sitemap.xml"));
});

// 404 Handler.
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "API route not found"
    });
});

// Global Error Handler.
app.use((err, req, res, next) => {
    console.error("Backend Error:", err);
    res.status(err.status || 500).json({
        success: false,
        message: err.status ? err.message : "Internal Server Error"
    });
});

// Start only after Turso and the required tables are ready.
connectDatabase()
    .then(() => {
        // Player-by-player request expiry is handled by profiles.js so one
        // unanswered player cannot invalidate another player's accepted stats.
        app.listen(PORT, () => {
            console.log(`SupShot Backend running on port ${PORT}`);
        });
    })
    .catch(error => {
        console.error("Turso database initialization failed:", error.message);
        process.exit(1);
    });
