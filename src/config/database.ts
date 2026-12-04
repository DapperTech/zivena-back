import dns from "node:dns";
import mongoose from "mongoose";
import { env } from "./env";

export const connectDatabase = async (): Promise<void> => {
  if (!env.mongoUri) throw new Error("MONGO_URI is required");
  if (env.nodeEnv === "production" && env.authBypass) {
    throw new Error("AUTH_BYPASS is forbidden in production");
  }
  if (env.nodeEnv === "production" && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error("FIREBASE_AUTH_EMULATOR_HOST is forbidden in production");
  }

  if (env.dnsServers.length > 0) {
    dns.setServers(env.dnsServers);
  }

  await mongoose.connect(env.mongoUri, {
    dbName: env.mongoDbName,
    autoCreate: false,
    autoIndex: false
  });
  console.info(`[db] Connected to MongoDB database "${mongoose.connection.name}".`);
};
