
const API_URL = "https://bek-ben-wedding.onrender.com";
const DEFAULT_CHUNK_SIZE = 8 * 1024 * 1024;

const fileInput = document.getElementById("file-input");
const dropZone = document.getElementById("drop-zone");
const fileList = document.getElementById("file-list");
const uploadButton = document.getElementById("upload-button");
const statusMessage = document.getElementById("status-message");
const guestName = document.getElementById("guest-name");

let selectedFiles = [];
let isUploading = false;

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }

  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getSessionKey(file, name) {
  return [
    "bek-ben-upload",
    encodeURIComponent(name),
    encodeURIComponent(file.name),
    file.size,
    file.lastModified
  ].join(":");
}

function saveSession(key, uploadId, chunkSize) {
  sessionStorage.setItem(key, JSON.stringify({
    uploadId,
    chunkSize
  }));
}

function loadSession(key) {
  try {
    const saved = sessionStorage.getItem(key);
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

function removeSession(key) {
  sessionStorage.removeItem(key);
}

function updateFiles(files) {
  if (isUploading) return;

  const acceptedFiles = Array.from(files || []).filter(file =>
    file.type.startsWith("image/") ||
    file.type.startsWith("video/")
  );

  selectedFiles = acceptedFiles.map(file => {
    const row = document.createElement("div");
    row.className = "file-item";

    const name = document.createElement("span");
    name.textContent = file.name;

    const size = document.createElement("span");
    size.textContent = formatBytes(file.size);

    const progress = document.createElement("progress");
    progress.max = 100;
    progress.value = 0;
    progress.className = "file-progress";

    const detail = document.createElement("small");
    detail.textContent = "Waiting to upload";

    row.append(name, size, progress, detail);

    return {
      file,
      row,
      progress,
      detail
    };
  });

  fileList.replaceChildren(...selectedFiles.map(item => item.row));

  uploadButton.disabled = selectedFiles.length === 0;
  uploadButton.textContent = selectedFiles.length
    ? `Share ${selectedFiles.length} file${selectedFiles.length === 1 ? "" : "s"}`
    : "Choose files to begin";

  statusMessage.textContent = selectedFiles.length
    ? `${selectedFiles.length} file(s) ready to upload.`
    : "Your memories will be privately shared with Bek & Ben.";
}

fileInput.addEventListener("change", event => {
  updateFiles(event.target.files);
});

["dragenter", "dragover"].forEach(type => {
  dropZone.addEventListener(type, event => {
    event.preventDefault();
    dropZone.classList.add("dragover");
  });
});

["dragleave", "drop"].forEach(type => {
  dropZone.addEventListener(type, event => {
    event.preventDefault();
    dropZone.classList.remove("dragover");
  });
});

dropZone.addEventListener("drop", event => {
  updateFiles(event.dataTransfer.files);
});

async function readResponse(response) {
  let data;

  try {
    data = await response.json();
  } catch {
    throw new Error("The server returned an invalid response.");
  }

  if (!response.ok) {
    const error = new Error(
      data.error || `Server error ${response.status}`
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

async function getUploadStatus(uploadId) {
  const response = await fetch(
    `${API_URL}/uploads/${uploadId}/status`
  );

  return readResponse(response);
}

async function createUpload(file, name) {
  const response = await fetch(`${API_URL}/uploads/create`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      guestName: name,
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      fileSize: file.size
    })
  });

  return readResponse(response);
}

async function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function uploadOneFile(item, name) {
  const file = item.file;

  if (file.size <= 0) {
    throw new Error(`${file.name} is empty.`);
  }

  const key = getSessionKey(file, name);
  let saved = loadSession(key);
  let uploadId;
  let chunkSize;
  let status;

  item.detail.textContent = "Checking for an existing upload...";

  // Try to recover a previously saved upload session.
  if (saved?.uploadId) {
    try {
      status = await getUploadStatus(saved.uploadId);
      uploadId = saved.uploadId;
      chunkSize = saved.chunkSize || DEFAULT_CHUNK_SIZE;

      item.detail.textContent = "Resuming previous upload...";
    } catch (error) {
      if (error.status !== 404) {
        throw error;
      }

      // The old session no longer exists.
      removeSession(key);
      saved = null;
    }
  }

  // Create a new session only when there is no recoverable session.
  if (!uploadId) {
    item.detail.textContent = "Preparing secure upload...";

    const session = await createUpload(file, name);

    uploadId = session.uploadId;
    chunkSize = session.chunkSize || DEFAULT_CHUNK_SIZE;

    // Save immediately so a page refresh won't lose the session ID.
    saveSession(key, uploadId, chunkSize);

    status = await getUploadStatus(uploadId);
  }

  let uploadedBytes = status.uploadedBytes;

  if (status.complete) {
    item.progress.value = 100;
    item.detail.textContent = "Successfully uploaded!";
    removeSession(key);
    return true;
  }

  item.progress.value = Math.min(
    100,
    Math.round((uploadedBytes / file.size) * 100)
  );

  while (!status.complete && uploadedBytes < file.size) {
    const start = uploadedBytes;
    const end = Math.min(start + chunkSize, file.size);
    const chunk = file.slice(start, end);

    item.detail.textContent =
      `Uploading ${formatBytes(uploadedBytes)} of ${formatBytes(file.size)}`;

    let response;

    try {
      response = await fetch(
        `${API_URL}/uploads/${uploadId}/chunk`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream"
          },
          body: chunk
        }
      );
    } catch {
      // Recover the confirmed position after a connection interruption.
      status = await getUploadStatus(uploadId);
      uploadedBytes = status.uploadedBytes;
      continue;
    }

    const result = await response.json().catch(() => ({}));

    if (response.status === 409) {
      // Wait for the server to finish processing, then check Google Drive.
      await wait(500);
      status = await getUploadStatus(uploadId);
      uploadedBytes = status.uploadedBytes;
      continue;
    }

    if (!response.ok) {
      throw new Error(
        result.error || `Upload failed for ${file.name}.`
      );
    }

    uploadedBytes = result.uploadedBytes;

    status = {
      complete: result.complete === true,
      uploadedBytes
    };

    const percentage = Math.min(
      100,
      Math.round((uploadedBytes / file.size) * 100)
    );

    item.progress.value = percentage;

    item.detail.textContent = status.complete
      ? "Upload complete!"
      : `${percentage}% uploaded`;
  }

  item.progress.value = 100;
  item.detail.textContent = "Successfully uploaded!";

  // Remove the saved session only after confirmed completion.
  removeSession(key);

  return true;
}

async function uploadFiles() {
  if (isUploading) return;

  const name = guestName.value.trim();

  if (name.length < 2) {
    statusMessage.textContent =
      "Please enter your name before continuing.";
    guestName.focus();
    return;
  }

  if (!selectedFiles.length) {
    statusMessage.textContent =
      "Please choose some photos or videos first.";
    return;
  }

  isUploading = true;
  uploadButton.disabled = true;
  uploadButton.textContent = "Uploading...";

  let successful = 0;
  const failedItems = [];

  for (const item of selectedFiles) {
    try {
      await uploadOneFile(item, name);
      successful++;
    } catch (error) {
      failedItems.push(item);
      item.detail.textContent = `Failed: ${error.message}`;
      console.error("File upload error:", error);
    }
  }

  isUploading = false;
  selectedFiles = failedItems;
  fileInput.value = "";

  if (failedItems.length === 0) {
    uploadButton.disabled = true;
    uploadButton.textContent = "Uploads complete!";

    statusMessage.textContent =
      `Thank you! All ${successful} file(s) have been shared with Bek & Ben.`;
  } else {
    uploadButton.disabled = false;
    uploadButton.textContent =
      `Retry ${failedItems.length} failed file${failedItems.length === 1 ? "" : "s"}`;

    statusMessage.textContent =
      `${successful} uploaded successfully. ${failedItems.length} failed. Select the failed files again after a refresh to resume them.`;
  }
}

uploadButton.addEventListener("click", uploadFiles);
