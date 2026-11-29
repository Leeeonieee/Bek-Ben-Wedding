
import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";
import { google } from "googleapis";
import fs from "node:fs/promises";
import uploadRoutes from "./routes/upload.js";
import { rateLimit } from "express-rate-limit";

dotenv.config();

const app = express();
// Allow Express to identify visitors behind Render's proxy.
app.set("trust proxy", 1);

// Limit how often guests can start uploads.
const createUploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Too many upload attempts. Please try again later."
  }
});

// Limit chunk requests while allowing large file uploads.
const chunkUploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 1000,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Too many upload requests. Please try again later."
  }
});
const PORT = process.env.PORT || 4000;

app.use(helmet());

app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:5500"
}));

app.use(express.json({ limit: "1mb" }));
app.use("/uploads/create", createUploadLimiter);
app.use("/uploads", chunkUploadLimiter);
app.use("/uploads", uploadRoutes);

const oauth2Client = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_REDIRECT_URI
);

if (process.env.GOOGLE_REFRESH_TOKEN) {
  oauth2Client.setCredentials({
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN
  });
}

const drive = google.drive({
  version: "v3",
  auth: oauth2Client
});

app.get("/", (req, res) => {
  res.json({
    message: "Bek & Ben Wedding uploader backend is running",
    version: "1.0.0"
  });
});

app.get("/health", (req, res) => {
  res.status(200).json({ status: "OK" });
});

// Start Google authentication
app.get("/auth/google", (req, res) => {
  const url = oauth2Client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    scope: [
      "https://www.googleapis.com/auth/drive.file"
    ]
  });

  res.redirect(url);
});

// Google authentication callback
app.get("/auth/google/callback", async (req, res) => {
  try {
    const { code } = req.query;

    if (!code) {
      return res.status(400).send("Google authentication code missing.");
    }

    const { tokens } = await oauth2Client.getToken(code);

    if (!tokens.refresh_token) {
      return res.status(400).send(
        "No refresh token received. Please try signing in again."
      );
    }

    oauth2Client.setCredentials(tokens);

    // Save refresh token to the local .env file
    const envPath = new URL("./.env", import.meta.url);
    let envContent = "";

    try {
      envContent = await fs.readFile(envPath, "utf8");
    } catch {
      envContent = "";
    }

    const updatedLines = envContent
      .split(/\r?\n/)
      .filter(line => !line.startsWith("GOOGLE_REFRESH_TOKEN="));

    updatedLines.push(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`);

    await fs.writeFile(
      envPath,
      updatedLines.join("\n") + "\n",
      "utf8"
    );

    // Confirm which Google account is connected
    const account = await drive.about.get({
      fields: "user(displayName,emailAddress)"
    });

    res.send(`
      <h2>Google Drive connected successfully!</h2>
      <p>Connected account: ${account.data.user.emailAddress}</p>
      <p>You can close this window and return to your project.</p>
    `);

  } catch (error) {
    console.error("Google authentication error:", error.message);
    res.status(500).send(
      "Google authentication failed. Check your backend terminal."
    );
  }
});

// Check Google Drive connection
app.get("/drive/status", async (req, res) => {
  try {
    const account = await drive.about.get({
      fields: "user(displayName,emailAddress)"
    });

    res.json({
      connected: true,
      account: account.data.user.emailAddress
    });

  } catch (error) {
    res.status(401).json({
      connected: false,
      message: "Google Drive is not connected yet."
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Bek & Ben backend running on port ${PORT}`);
});
