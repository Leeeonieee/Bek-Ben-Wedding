
import express from "express";
import crypto from "node:crypto";
import { requireGalleryAuth } from "../middleware/galleryAuth.js";

const router = express.Router();

const MEDIA_LINK_DURATION_SECONDS = 10 * 60;

let driveClient;

function safeCompare(first, second) {
  const a = Buffer.from(String(first));
  const b = Buffer.from(String(second));

  if (a.length !== b.length) return false;

  return crypto.timingSafeEqual(a, b);
}

function createMediaSignature(fileId, expires) {
  return crypto
    .createHmac("sha256", process.env.GALLERY_SESSION_SECRET)
    .update(`${fileId}:${expires}`)
    .digest("base64url");
}

function createMediaUrl(fileId) {
  const expires =
    Math.floor(Date.now() / 1000) + MEDIA_LINK_DURATION_SECONDS;

  const signature = createMediaSignature(fileId, expires);

  return `/gallery/media/${encodeURIComponent(fileId)}?expires=${expires}&signature=${signature}`;
}

function safeFilename(name) {
  return String(name || "wedding-memory")
    .replace(/[\r\n"]/g, "_")
    .replace(/[\\/]/g, "_");
}

async function listDriveFolder(folderId) {
  const files = [];
  let pageToken;

  do {
    const response = await driveClient.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      pageSize: 1000,
      pageToken,
      orderBy: "name",
      fields: "nextPageToken, files(id,name,mimeType,size,modifiedTime)",
      supportsAllDrives: true,
      includeItemsFromAllDrives: true
    });

    files.push(...(response.data.files || []));
    pageToken = response.data.nextPageToken;
  } while (pageToken);

  return files;
}

// GET /gallery/files
router.get("/files", requireGalleryAuth, async (req, res) => {
  try {
    const rootFolderId = process.env.GOOGLE_DRIVE_FOLDER_ID;

    if (!rootFolderId) {
      return res.status(503).json({
        error: "The wedding Google Drive folder is not configured."
      });
    }

    const guestFolders = await listDriveFolder(rootFolderId);

    const folders = guestFolders.filter(
      item => item.mimeType === "application/vnd.google-apps.folder"
    );

    const gallery = [];

    for (const folder of folders) {
      const driveFiles = await listDriveFolder(folder.id);

      const mediaFiles = driveFiles
        .filter(file =>
          file.mimeType?.startsWith("image/") ||
          file.mimeType?.startsWith("video/")
        )
        .map(file => ({
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          size: file.size ? Number(file.size) : null,
          modifiedTime: file.modifiedTime || null,
          mediaUrl: createMediaUrl(file.id)
        }));

      gallery.push({
        guestName: folder.name,
        files: mediaFiles
      });
    }

    gallery.sort((a, b) =>
      a.guestName.localeCompare(b.guestName)
    );

    res.set("Cache-Control", "no-store");

    res.json({
      success: true,
      guestCount: gallery.length,
      fileCount: gallery.reduce(
        (total, guest) => total + guest.files.length,
        0
      ),
      guests: gallery
    });
  } catch (error) {
    console.error("Gallery listing error:", error.message);

    res.status(500).json({
      error: "Could not load the wedding gallery."
    });
  }
});

// GET /gallery/media/:fileId
// Streams the original Google Drive file.
// Add ?download=1 to download rather than display it.
router.get("/media/:fileId", async (req, res) => {
  try {
    const secret = process.env.GALLERY_SESSION_SECRET;
    const { fileId } = req.params;
    const expires = Number(req.query.expires);
    const suppliedSignature = req.query.signature;
    const download = req.query.download === "1";

    if (
      !secret ||
      secret.length < 64 ||
      !fileId ||
      !Number.isInteger(expires) ||
      typeof suppliedSignature !== "string"
    ) {
      return res.status(401).send("Invalid or expired media link.");
    }

    const now = Math.floor(Date.now() / 1000);

    if (
      expires <= now ||
      expires > now + MEDIA_LINK_DURATION_SECONDS
    ) {
      return res.status(401).send("This media link has expired.");
    }

    const expectedSignature = createMediaSignature(fileId, expires);

    if (!safeCompare(suppliedSignature, expectedSignature)) {
      return res.status(401).send("Invalid media link.");
    }

    const metadataResponse = await driveClient.files.get({
      fileId,
      fields: "id,name,mimeType,size"
    });

    const metadata = metadataResponse.data;

    if (
      !metadata.mimeType?.startsWith("image/") &&
      !metadata.mimeType?.startsWith("video/")
    ) {
      return res.status(403).send("This file type is not available.");
    }

    const filename = safeFilename(metadata.name);

    const mediaOptions = {
      responseType: "stream"
    };

    if (req.headers.range && !download) {
      mediaOptions.headers = {
        Range: req.headers.range
      };
    }

    const mediaResponse = await driveClient.files.get(
      {
        fileId,
        alt: "media"
      },
      mediaOptions
    );

    const stream = mediaResponse.data;
    const responseHeaders = mediaResponse.headers || {};

    res.set("Content-Type", metadata.mimeType);
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Cache-Control", "private, no-store");

    if (download) {
      res.set(
        "Content-Disposition",
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
    } else {
      res.set(
        "Content-Disposition",
        `inline; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.set("Accept-Ranges", "bytes");
    }

    if (responseHeaders["content-range"] && !download) {
      res.set("Content-Range", responseHeaders["content-range"]);
    }

    if (responseHeaders["content-length"]) {
      res.set("Content-Length", responseHeaders["content-length"]);
    } else if (!req.headers.range && metadata.size) {
      res.set("Content-Length", metadata.size);
    }

    if (
      !download &&
      req.headers.range &&
      responseHeaders["content-range"]
    ) {
      res.status(206);
    } else {
      res.status(200);
    }

    stream.on("error", error => {
      console.error("Google Drive media stream error:", error.message);

      if (!res.headersSent) {
        res.status(502).end("Could not retrieve this file.");
      } else {
        res.destroy(error);
      }
    });

    stream.pipe(res);
  } catch (error) {
    console.error("Gallery media error:", error.message);

    if (!res.headersSent) {
      res.status(500).send("Could not retrieve this media file.");
    } else {
      res.destroy(error);
    }
  }
});

export default function createGalleryRouter(drive) {
  driveClient = drive;
  return router;
}
