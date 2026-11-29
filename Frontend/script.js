const fileInput = document.getElementById("file-input");
const dropZone = document.getElementById("drop-zone");
const fileList = document.getElementById("file-list");
const uploadButton = document.getElementById("upload-button");
const statusMessage = document.getElementById("status-message");
const guestName = document.getElementById("guest-name");

let selectedFiles = [];

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function updateFiles(files) {
  selectedFiles = Array.from(files || []).filter(file =>
    file.type.startsWith("image/") || file.type.startsWith("video/")
  );
  fileList.replaceChildren();

  selectedFiles.forEach(file => {
    const item = document.createElement("div");
    item.className = "file-item";
    const name = document.createElement("span");
    name.textContent = file.name;
    const size = document.createElement("span");
    size.textContent = formatBytes(file.size);
    item.append(name, size);
    fileList.append(item);
  });

  uploadButton.disabled = selectedFiles.length === 0;
  uploadButton.textContent = selectedFiles.length
    ? `Ready to share ${selectedFiles.length} file${selectedFiles.length === 1 ? "" : "s"}`
    : "Choose files to begin";
  statusMessage.textContent = selectedFiles.length
    ? "Your files are selected. Uploading will be enabled once the secure storage connection is configured."
    : "Your memories will be privately shared with Bek & Ben.";
}

fileInput.addEventListener("change", event => updateFiles(event.target.files));

["dragenter", "dragover"].forEach(type => dropZone.addEventListener(type, event => {
  event.preventDefault();
  dropZone.classList.add("dragover");
}));
["dragleave", "drop"].forEach(type => dropZone.addEventListener(type, event => {
  event.preventDefault();
  dropZone.classList.remove("dragover");
}));
dropZone.addEventListener("drop", event => updateFiles(event.dataTransfer.files));

uploadButton.addEventListener("click", () => {
  if (!guestName.value.trim()) {
    statusMessage.textContent = "Please enter your name before continuing.";
    guestName.focus();
    return;
  }
  statusMessage.textContent = "Your files are ready. Secure uploading will be connected in the next build stage.";
});
