
import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";
import crypto from "node:crypto";
import { google } from "googleapis";
import fs from "node:fs/promises";
import uploadRoutes from "./routes/upload.js";
import createGalleryRouter from "./routes/gallery.js";
import { rateLimit } from "express-rate-limit";
import { createGalleryToken } from "./middleware/galleryAuth.js";

dotenv.config();

const app = express();

app.set("trust proxy", 1);

const PORT = process.env.PORT || 4000;

// Compare credentials without revealing which part was incorrect.
function safeCompareStrings(first, second) {
  const firstHash = crypto
    .createHash("sha256")
    .update(String(first))
    .digest();

  const secondHash = crypto
    .createHash("sha256")
    .update(String(second))
    .digest();

  return crypto.timingSafeEqual(firstHash, secondHash);
}

// Limit upload creation attempts.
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

// Limit gallery login attempts.
const galleryLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Too many login attempts. Please try again later."
  }
});

app.use(
  helmet({
    crossOriginResourcePolicy: {
      policy: "cross-origin"
    }
  })
);

app.use(cors({
  origin: process.env.FRONTEND_URL || "http://localhost:5500",
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));

app.use(express.json({ limit: "1mb" }));

// Private gallery login.
app.post("/gallery/login", galleryLoginLimiter, (req, res) => {
  try {
    const configuredUsername = process.env.GALLERY_USERNAME;
    const configuredPassword = process.env.GALLERY_PASSWORD;
    const sessionSecret = process.env.GALLERY_SESSION_SECRET;

    if (
      !configuredUsername ||
      !configuredPassword ||
      !sessionSecret ||
      sessionSecret.length < 64
    ) {
      return res.status(503).json({
        error: "Gallery login is not configured correctly."
      });
    }

    const { username, password } = req.body || {};

    if (
      typeof username !== "string" ||
      typeof password !== "string"
    ) {
      return res.status(400).json({
        error: "Please enter your username and password."
      });
    }

    const usernameMatches = safeCompareStrings(
      username,
      configuredUsername
    );

    const passwordMatches = safeCompareStrings(
      password,
      configuredPassword
    );

    if (!usernameMatches || !passwordMatches) {
      return res.status(401).json({
        error: "Incorrect username or password."
      });
    }

    const token = createGalleryToken(configuredUsername);

    res.json({
      success: true,
      token,
      expiresIn: 8 * 60 * 60
    });

  } catch (error) {
    console.error("Gallery login error:", error.message);

    res.status(500).json({
      error: "Could not sign in. Please try again."
    });
  }
});

// Guest upload routes.
app.use("/uploads/create", createUploadLimiter);
app.use("/uploads", chunkUploadLimiter);
app.use("/uploads", uploadRoutes);

// Google OAuth connection.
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

// Connect the private gallery to Google Drive.
app.use("/gallery", createGalleryRouter(drive));

// Backend home.
app.get("/", (req, res) => {
  res.json({
    message: "Bek & Ben Wedding uploader backend is running",
    version: "1.0.0"
  });
});

// Health check.
app.get("/health", (req, res) => {
  res.status(200).json({ status: "OK" });
});

// Start Google authentication.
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

// Google authentication callback.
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

    // Save refresh token to the local .env file.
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

    // Confirm which Google account is connected.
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


// Check Google Drive connection.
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
    console.error("Google Drive connection error:", error);

    res.status(401).json({
      connected: false,
      message: error.message,
      code: error.code
    });
  }
});


app.listen(PORT, "0.0.0.0", () => {
  console.log(`Bek & Ben backend running on port ${PORT}`);
});
