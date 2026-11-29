
import dotenv from "dotenv";
import { google } from "googleapis";

dotenv.config();

const auth = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  process.env.GOOGLE_REDIRECT_URI
);

auth.setCredentials({
  refresh_token: process.env.GOOGLE_REFRESH_TOKEN
});

const drive = google.drive({
  version: "v3",
  auth
});

function cleanName(value) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function escapeDriveQuery(value) {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

// Find an existing guest folder or create one.
export async function getGuestFolder(guestName) {
  const name = cleanName(guestName);

  if (!name) {
    throw new Error("Guest name is required.");
  }

  const parentId = process.env.GOOGLE_DRIVE_FOLDER_ID;

  if (!parentId) {
    throw new Error("Wedding Drive folder ID is missing.");
  }

  const queryName = escapeDriveQuery(name);

  const existing = await drive.files.list({
    q: [
      `'${parentId}' in parents`,
      `name = '${queryName}'`,
      "mimeType = 'application/vnd.google-apps.folder'",
      "trashed = false"
    ].join(" and "),
    fields: "files(id,name)",
    pageSize: 10
  });

  if (existing.data.files?.length) {
    return existing.data.files[0];
  }

  const created = await drive.files.create({
    requestBody: {
      name,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId]
    },
    fields: "id,name"
  });

  return created.data;
}

// Create a Google Drive resumable upload session.
export async function createUploadSession({
  folderId,
  fileName,
  mimeType,
  fileSize
}) {
  const safeFileName = cleanName(fileName);

  if (!safeFileName) {
    throw new Error("A valid file name is required.");
  }

  const tokenResult = await auth.getAccessToken();
  const accessToken = tokenResult.token;

  if (!accessToken) {
    throw new Error("Could not obtain Google access token.");
  }

  const response = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": mimeType,
        "X-Upload-Content-Length": String(fileSize)
      },
      body: JSON.stringify({
        name: safeFileName,
        mimeType,
        parents: [folderId]
      })
    }
  );

  if (!response.ok) {
    const message = await response.text();
    throw new Error(`Google upload session failed: ${message}`);
  }

  const sessionUrl = response.headers.get("location");

  if (!sessionUrl) {
    throw new Error("Google did not return an upload session URL.");
  }

  return sessionUrl;
}

// Forward one file chunk to Google Drive.
export async function sendUploadChunk({
  sessionUrl,
  chunk,
  start,
  end,
  totalSize
}) {
  const response = await fetch(sessionUrl, {
    method: "PUT",
    headers: {
      "Content-Length": String(chunk.length),
      "Content-Range": `bytes ${start}-${end}/${totalSize}`
    },
    body: chunk
  });

  const responseText = await response.text();

  if (response.status === 308) {
    return {
      complete: false,
      status: 308,
      range: response.headers.get("range")
    };
  }

  if (response.ok) {
    return {
      complete: true,
      status: response.status,
      file: responseText ? JSON.parse(responseText) : null
    };
  }

  throw new Error(
    `Google rejected the upload chunk (${response.status}): ${responseText}`
  );
}
export async function getUploadStatus({
  sessionUrl,
  totalSize
}) {
  const response = await fetch(sessionUrl, {
    method: "PUT",
    headers: {
      "Content-Length": "0",
      "Content-Range": `bytes */${totalSize}`
    }
  });

  const responseText = await response.text();

  if (response.status === 308) {
    const match = response.headers
      .get("range")
      ?.match(/bytes=0-(\d+)/);

    return {
      complete: false,
      uploadedBytes: match
        ? Number(match[1]) + 1
        : 0
    };
  }

  if (response.ok) {
    return {
      complete: true,
      uploadedBytes: totalSize,
      file: responseText
        ? JSON.parse(responseText)
        : null
    };
  }

  throw new Error(
    `Could not check Google upload status (${response.status}): ${responseText}`
  );
}