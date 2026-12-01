const express = require("express");
const router = express.Router();

// Confirms frontend/backend API communication and Turso connectivity.
router.get("/", async (req, res) => {
    try {
        const db = req.app.locals.db;
        if (!db) {
            return res.status(503).json({
                success: false,
                message: "Backend is running, but the database is not connected."
            });
        }

        await db.execute("SELECT 1");
        res.status(200).json({
            success: true,
            message: "Frontend, backend and database communication is ready!",
            data: {
                project: "SupShot",
                backend: "Express.js",
                database: "Turso connected"
            }
        });
    } catch (error) {
        console.error("Backend test failed:", error.message);
        res.status(503).json({
            success: false,
            message: "Backend is reachable, but database communication failed."
        });
    }
});

module.exports = router;
