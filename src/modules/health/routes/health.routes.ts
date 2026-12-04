import { Router } from "express";

import { connection } from "mongoose";

export const healthRoutes = Router();

healthRoutes.get("/health", (_req, res) => {
  res.status(200).json({
    success: true,
    data: {
      status: "ok",
      service: "zivena-back",
      timestamp: new Date().toISOString()
    }
  });
});

healthRoutes.get("/ready", async (_req, res) => {
  try {
    if (connection.readyState !== 1 || !connection.db) {
      res.status(503).json({ success: false, data: { status: "unavailable" } });
      return;
    }
    await connection.db.command({ ping: 1 }, { timeoutMS: 1000 });
    res.json({ success: true, data: { status: "ready" } });
  } catch {
    res.status(503).json({ success: false, data: { status: "unavailable" } });
  }
});
