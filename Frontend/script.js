
const API_URL = "http://localhost:4000";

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

function updateFiles(files) {
  if (isUploading) return;

  selectedFiles = Array.from(files || []).filter(file =>
    file.type.startsWith("image/") ||
    file.type.startsWith("video/")
  );

  fileList.replaceChildren();

  selectedFiles.forEach((file, index) => {
    const item = document.createElement("div");
    item.className = "file-item";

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

    item.append(name, size, progress, detail);
    fileList.append(item);

    selectedFiles[index] = {
      file,
      progress,
      detail
    };
  });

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
    throw new Error(data.error || `Server error ${response.status}`);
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

async function uploadOneFile(item, name) {
  const file = item.file;

  if (file.size <= 0) {
    throw new Error(`${file.name} is empty.`);
  }

  item.detail.textContent = "Preparing secure upload...";

  const session = await createUpload(file, name);

  const uploadId = session.uploadId;
  const chunkSize = session.chunkSize;

  let uploadedBytes = 0;

  // Ask Google Drive for the confirmed upload position.
  let status = await getUploadStatus(uploadId);

  uploadedBytes = status.uploadedBytes;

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
    } catch (error) {
      // Recover the confirmed position after a connection interruption.
      status = await getUploadStatus(uploadId);
      uploadedBytes = status.uploadedBytes;

      if (!status.complete && uploadedBytes === start) {
        throw new Error(
          `Connection interrupted while uploading ${file.name}. Please retry.`
        );
      }

      continue;
    }

    const result = await response.json().catch(() => ({}));

    if (response.status === 409) {
      // The server recovered the upload position.
      uploadedBytes = result.uploadedBytes;

      if (!Number.isSafeInteger(uploadedBytes)) {
        status = await getUploadStatus(uploadId);
        uploadedBytes = status.uploadedBytes;
      }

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

  return true;
}

async function uploadFiles() {
  if (isUploading) return;

  const name = guestName.value.trim();

  if (name.length < 2) {
    statusMessage.textContent = "Please enter your name before continuing.";
    guestName.focus();
    return;
  }

  if (!selectedFiles.length) {
    statusMessage.textContent = "Please choose some photos or videos first.";
    return;
  }

  isUploading = true;
  uploadButton.disabled = true;
  uploadButton.textContent = "Uploading...";

  let successful = 0;
  let failed = 0;

  for (const item of selectedFiles) {
    try {
      await uploadOneFile(item, name);
      successful++;
    } catch (error) {
      failed++;
      item.detail.textContent = `Failed: ${error.message}`;
      console.error("File upload error:", error);
    }
  }

  isUploading = false;
  uploadButton.disabled = false;

  if (failed === 0) {
    statusMessage.textContent =
      `Thank you! All ${successful} file(s) have been shared with Bek & Ben.`;

    uploadButton.textContent = "Uploads complete!";
  } else {
    statusMessage.textContent =
      `${successful} uploaded successfully. ${failed} failed. Please try selecting the failed files again.`;

    uploadButton.textContent = "Try again";
  }

  // Keep successful files visible, but allow a new selection.
  fileInput.value = "";
}

uploadButton.addEventListener("click", uploadFiles);
