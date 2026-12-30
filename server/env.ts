// Import this before anything that reads process.env. It loads a local .env file when there is
// one; hosts such as Replit set the variables themselves. Variables already set are kept.
import { existsSync } from "fs";

if (existsSync(".env")) process.loadEnvFile(".env");
