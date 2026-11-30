
import crypto from "node:crypto";

const SESSION_DURATION_SECONDS = 8 * 60 * 60;

function sign(value) {
  return crypto
    .createHmac("sha256", process.env.GALLERY_SESSION_SECRET)
    .update(value)
    .digest("base64url");
}

function safeCompare(a, b) {
  const first = Buffer.from(String(a));
  const second = Buffer.from(String(b));

  if (first.length !== second.length) {
    return false;
  }

  return crypto.timingSafeEqual(first, second);
}

export function createGalleryToken(username) {
  const secret = process.env.GALLERY_SESSION_SECRET;

  if (!secret || secret.length < 64) {
    throw new Error("Gallery session secret is missing or too short.");
  }

  const now = Math.floor(Date.now() / 1000);

  const payload = {
    username,
    issuedAt: now,
    expiresAt: now + SESSION_DURATION_SECONDS
  };

  const encodedPayload = Buffer
    .from(JSON.stringify(payload))
    .toString("base64url");

  const signature = sign(encodedPayload);

  return `${encodedPayload}.${signature}`;
}

export function requireGalleryAuth(req, res, next) {
  try {
    const secret = process.env.GALLERY_SESSION_SECRET;

    if (!secret || secret.length < 64) {
      return res.status(503).json({
        error: "Gallery authentication is not configured."
      });
    }

    const authorization = req.headers.authorization || "";

    if (!authorization.startsWith("Bearer ")) {
      return res.status(401).json({
        error: "Please sign in to access the private gallery."
      });
    }

    const token = authorization.slice(7);
    const parts = token.split(".");

    if (parts.length !== 2) {
      return res.status(401).json({
        error: "Invalid gallery session."
      });
    }

    const [encodedPayload, suppliedSignature] = parts;
    const expectedSignature = sign(encodedPayload);

    if (!safeCompare(suppliedSignature, expectedSignature)) {
      return res.status(401).json({
        error: "Invalid gallery session."
      });
    }

    const payload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8")
    );

    const now = Math.floor(Date.now() / 1000);

    if (
      typeof payload.username !== "string" ||
      payload.username !== process.env.GALLERY_USERNAME ||
      !Number.isInteger(payload.expiresAt) ||
      payload.expiresAt <= now
    ) {
      return res.status(401).json({
        error: "Your gallery session has expired. Please sign in again."
      });
    }

    req.galleryUser = payload.username;

    next();

  } catch (error) {
    console.error("Gallery authentication error:", error.message);

    return res.status(401).json({
      error: "Could not verify your gallery session."
    });
  }
}
