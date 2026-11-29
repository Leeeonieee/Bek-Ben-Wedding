
import express from "express";
import { v4 as uuidv4 } from "uuid";
import {
  getGuestFolder,
  createUploadSession,
  sendUploadChunk,
  getUploadStatus
} from "../services/googleDrive.js";

const router = express.Router();

const CHUNK_SIZE = 8 * 1024 * 1024;

// Google Drive's maximum individual file size.
// Actual capacity is also subject to your Drive quota.
const MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024 * 1024;

const ALLOWED_FILES = {
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  png: ["image/png"],
  gif: ["image/gif"],
  webp: ["image/webp"],
  heic: ["image/heic", "image/heif"],
  heif: ["image/heif", "image/heic"],
  avif: ["image/avif"],
  tif: ["image/tiff"],
  tiff: ["image/tiff"],
  bmp: ["image/bmp"],
  mp4: ["video/mp4"],
  m4v: ["video/x-m4v", "video/mp4"],
  mov: ["video/quicktime"],
  webm: ["video/webm"],
  avi: ["video/x-msvideo"],
  mkv: ["video/x-matroska"],
  "3gp": ["video/3gpp"],
  "3g2": ["video/3gpp2"],
  mts: ["video/mp2t"],
  m2ts: ["video/mp2t"]
};

const activeUploads = new Map();

function validateFile(fileName, mimeType, fileSize) {
  const extension = fileName.split(".").pop()?.toLowerCase();
  const allowedMimeTypes = ALLOWED_FILES[extension];

  if (!allowedMimeTypes) {
    return "This file extension is not supported.";
  }

  if (
    mimeType &&
    mimeType !== "application/octet-stream" &&
    !allowedMimeTypes.includes(mimeType.toLowerCase())
  ) {
    return "The file type does not match its extension.";
  }

  if (
    !Number.isSafeInteger(fileSize) ||
    fileSize <= 0 ||
    fileSize > MAX_FILE_SIZE
  ) {
    return "The file size is invalid or exceeds the supported limit.";
  }

  return null;
}

// Create a new upload session.
router.post("/create", async (req, res) => {
  try {
    const { guestName, fileName, mimeType, fileSize } = req.body || {};

    if (
      typeof guestName !== "string" ||
      typeof fileName !== "string" ||
      typeof mimeType !== "string"
    ) {
      return res.status(400).json({
        error: "Guest name, file name and file type are required."
      });
    }

    const cleanGuestName = guestName.trim();
    const cleanFileName = fileName.trim();
    const size = Number(fileSize);

    if (
      cleanGuestName.length < 2 ||
      cleanGuestName.length > 80 ||
      cleanFileName.length > 200
    ) {
      return res.status(400).json({
        error: "Please check the guest name and file name."
      });
    }

    const validationError = validateFile(
      cleanFileName,
      mimeType,
      size
    );

    if (validationError) {
      return res.status(400).json({
        error: validationError
      });
    }

    const guestFolder = await getGuestFolder(cleanGuestName);

    const sessionUrl = await createUploadSession({
      folderId: guestFolder.id,
      fileName: cleanFileName,
      mimeType: mimeType || "application/octet-stream",
      fileSize: size
    });

    const uploadId = uuidv4();

    activeUploads.set(uploadId, {
      sessionUrl,
      fileSize: size,
      nextOffset: 0,
      busy: false,
      guestFolderName: guestFolder.name,
      fileName: cleanFileName
    });

    res.status(201).json({
      uploadId,
      chunkSize: CHUNK_SIZE,
      guestFolder: guestFolder.name
    });

  } catch (error) {
    console.error("Create upload error:", error.message);

    res.status(500).json({
      error: "Could not start this upload."
    });
  }
});

// Check the confirmed upload position with Google Drive.
router.get("/:uploadId/status", async (req, res) => {
  const upload = activeUploads.get(req.params.uploadId);

  if (!upload) {
    return res.status(404).json({
      error: "Upload session not found. Please start again."
    });
  }

  if (upload.busy) {
    return res.status(409).json({
      error: "This upload is currently processing a chunk."
    });
  }

  upload.busy = true;

  try {
    const status = await getUploadStatus({
      sessionUrl: upload.sessionUrl,
      totalSize: upload.fileSize
    });

    upload.nextOffset = status.uploadedBytes;

    if (status.complete) {
      activeUploads.delete(req.params.uploadId);

      return res.json({
        complete: true,
        uploadedBytes: upload.fileSize,
        file: status.file
      });
    }

    return res.json({
      complete: false,
      uploadedBytes: upload.nextOffset,
      totalBytes: upload.fileSize
    });

  } catch (error) {
    console.error("Upload status error:", error.message);

    return res.status(502).json({
      error: "Could not check the upload status."
    });

  } finally {
    upload.busy = false;
  }
});
// Receive and forward one chunk.
router.post(
  "/:uploadId/chunk",
  express.raw({
    type: "application/octet-stream",
    limit: "9mb"
  }),
  async (req, res) => {
    const upload = activeUploads.get(req.params.uploadId);

    if (!upload) {
      return res.status(404).json({
        error: "Upload session not found. Please start again."
      });
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({
        error: "No upload data was received."
      });
    }

    if (upload.busy) {
      return res.status(409).json({
        error: "This upload is already processing a chunk."
      });
    }

    const start = upload.nextOffset;
    const end = start + req.body.length - 1;

    if (
      req.body.length > CHUNK_SIZE ||
      end >= upload.fileSize ||
      (end + 1 < upload.fileSize && req.body.length % (256 * 1024) !== 0)
    ) {
      return res.status(400).json({
        error: "Invalid chunk size or upload position."
      });
    }

    upload.busy = true;

    try {
      const result = await sendUploadChunk({
        sessionUrl: upload.sessionUrl,
        chunk: req.body,
        start,
        end,
        totalSize: upload.fileSize
      });

      if (result.complete) {
        activeUploads.delete(req.params.uploadId);

        return res.json({
          complete: true,
          uploadedBytes: upload.fileSize,
          file: result.file
        });
      }

      const match = result.range?.match(/bytes=0-(\d+)/);

      upload.nextOffset = match
        ? Number(match[1]) + 1
        : 0;

      return res.json({
        complete: false,
        uploadedBytes: upload.nextOffset,
        totalBytes: upload.fileSize
      });

    } catch (error) {
      console.error("Chunk upload error:", error.message);

      return res.status(502).json({
        error: "Google Drive could not accept this chunk. Please retry."
      });

    } finally {
      upload.busy = false;
    }
  }
);

export default router;
