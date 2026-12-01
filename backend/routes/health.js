const express = require("express");
const router = express.Router();

// Health check also verifies that the API can reach Turso.
router.get("/", async (req, res) => {
    try {
        const db = req.app.locals.db;
        if (!db) {
            return res.status(503).json({
                success: false,
                status: "degraded",
                database: "disconnected",
                project: "SupShot Backend",
                timestamp: new Date().toISOString()
            });
        }

        await db.execute("SELECT 1");
        res.status(200).json({
            success: true,
            status: "online",
            database: "connected",
            project: "SupShot Backend",
            timestamp: new Date().toISOString()
        });
    } catch (error) {
        console.error("Health check failed:", error.message);
        res.status(503).json({
            success: false,
            status: "degraded",
            database: "disconnected",
            project: "SupShot Backend",
            timestamp: new Date().toISOString()
        });
    }
});

module.exports = router;
