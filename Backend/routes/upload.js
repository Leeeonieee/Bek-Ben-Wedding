
import express from "express";
import { v4 as uuidv4 } from "uuid";

import db from "../database.js";

import {
  getGuestFolder,
  createUploadSession,
  sendUploadChunk,
  getUploadStatus
} from "../services/googleDrive.js";

const router = express.Router();

const CHUNK_SIZE = 8 * 1024 * 1024;
const MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024 * 1024;

// Prevent two simultaneous chunks for the same upload.
const busyUploads = new Set();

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

function getUpload(uploadId) {
  return db.prepare(`
    SELECT *
    FROM upload_sessions
    WHERE id = ?
  `).get(uploadId);
}

function updateUploadOffset(uploadId, offset) {
  db.prepare(`
    UPDATE upload_sessions
    SET next_offset = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(offset, uploadId);
}

// Create a new upload session.
router.post("/create", async (req, res) => {
  try {
    const {
      guestName,
      fileName,
      mimeType,
      fileSize
    } = req.body || {};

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
      cleanFileName.length < 1 ||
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
      mimeType,
      fileSize: size
    });

    const uploadId = uuidv4();

    db.prepare(`
      INSERT INTO upload_sessions (
        id,
        session_url,
        file_size,
        next_offset,
        guest_folder_name,
        file_name
      )
      VALUES (?, ?, ?, 0, ?, ?)
    `).run(
      uploadId,
      sessionUrl,
      size,
      guestFolder.name,
      cleanFileName
    );

    return res.status(201).json({
      uploadId,
      chunkSize: CHUNK_SIZE,
      guestFolder: guestFolder.name
    });

  } catch (error) {
    console.error("Create upload error:", error.message);

    return res.status(500).json({
      error: "Could not start this upload."
    });
  }
});

// Check the confirmed upload position with Google Drive.
router.get("/:uploadId/status", async (req, res) => {
  const upload = getUpload(req.params.uploadId);

  if (!upload) {
    return res.status(404).json({
      error: "Upload session not found. Please start again."
    });
  }

  if (busyUploads.has(upload.id)) {
    return res.status(409).json({
      error: "This upload is currently processing a chunk."
    });
  }

  busyUploads.add(upload.id);

  try {
    if (upload.next_offset >= upload.file_size) {
      return res.json({
        complete: true,
        uploadedBytes: upload.file_size,
        totalBytes: upload.file_size
      });
    }

    const status = await getUploadStatus({
      sessionUrl: upload.session_url,
      totalSize: upload.file_size
    });

    updateUploadOffset(
      upload.id,
      status.uploadedBytes
    );

    if (status.complete) {
      return res.json({
        complete: true,
        uploadedBytes: upload.file_size,
        totalBytes: upload.file_size,
        file: status.file
      });
    }

    return res.json({
      complete: false,
      uploadedBytes: status.uploadedBytes,
      totalBytes: upload.file_size
    });

  } catch (error) {
    console.error("Upload status error:", error.message);

    return res.status(502).json({
      error: "Could not check the upload status."
    });

  } finally {
    busyUploads.delete(upload.id);
  }
});

// Receive and forward one upload chunk.
router.post(
  "/:uploadId/chunk",
  express.raw({
    type: "application/octet-stream",
    limit: "9mb"
  }),
  async (req, res) => {
    const upload = getUpload(req.params.uploadId);

    if (!upload) {
      return res.status(404).json({
        error: "Upload session not found. Please start again."
      });
    }

    if (busyUploads.has(upload.id)) {
      return res.status(409).json({
        error: "This upload is already processing a chunk."
      });
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({
        error: "No upload data was received."
      });
    }

    if (upload.next_offset >= upload.file_size) {
      return res.json({
        complete: true,
        uploadedBytes: upload.file_size,
        totalBytes: upload.file_size
      });
    }

    const start = upload.next_offset;
    const end = start + req.body.length - 1;

    if (
      req.body.length > CHUNK_SIZE ||
      end >= upload.file_size ||
      (
        end + 1 < upload.file_size &&
        req.body.length % (256 * 1024) !== 0
      )
    ) {
      return res.status(400).json({
        error: "Invalid chunk size or upload position."
      });
    }

    busyUploads.add(upload.id);

    try {
      let result;

      try {
        result = await sendUploadChunk({
          sessionUrl: upload.session_url,
          chunk: req.body,
          start,
          end,
          totalSize: upload.file_size
        });

      } catch (uploadError) {
        console.error(
          "Chunk interrupted. Checking Google Drive:",
          uploadError.message
        );

        const status = await getUploadStatus({
          sessionUrl: upload.session_url,
          totalSize: upload.file_size
        });

        updateUploadOffset(
          upload.id,
          status.uploadedBytes
        );

        if (status.complete) {
          return res.json({
            complete: true,
            uploadedBytes: upload.file_size,
            totalBytes: upload.file_size,
            file: status.file,
            recovered: true
          });
        }

        return res.status(409).json({
          error: "Upload position recovered. Please retry from the confirmed position.",
          uploadedBytes: status.uploadedBytes,
          totalBytes: upload.file_size
        });
      }

      if (result.complete) {
        updateUploadOffset(
          upload.id,
          upload.file_size
        );

        return res.json({
          complete: true,
          uploadedBytes: upload.file_size,
          totalBytes: upload.file_size,
          file: result.file
        });
      }

      let nextOffset;

      const match = result.range?.match(/bytes=0-(\d+)/);

      if (match) {
        nextOffset = Number(match[1]) + 1;
      } else {
        // Google did not provide a Range header.
        // Ask Google for the confirmed upload position.
        const status = await getUploadStatus({
          sessionUrl: upload.session_url,
          totalSize: upload.file_size
        });

        if (status.complete) {
          updateUploadOffset(
            upload.id,
            upload.file_size
          );

          return res.json({
            complete: true,
            uploadedBytes: upload.file_size,
            totalBytes: upload.file_size,
            file: status.file,
            recovered: true
          });
        }

        nextOffset = status.uploadedBytes;
      }

      updateUploadOffset(
        upload.id,
        nextOffset
      );

      return res.json({
        complete: false,
        uploadedBytes: nextOffset,
        totalBytes: upload.file_size
      });

    } catch (error) {
      console.error("Chunk upload error:", error.message);

      return res.status(502).json({
        error: "Google Drive could not confirm the upload position. Please check the upload status."
      });

    } finally {
      busyUploads.delete(upload.id);
    }
  }
);

export default router;
